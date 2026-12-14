/**
 * AgentPersonalProcessor — 把 Agent 个人空间（主页 / 技能 / 记忆）的说明并入本轮提示词。
 *
 * 一个 Agent 拥有一份独立的个人主页目录 `~/vico/agents/{agent-id}`，其下三个子目录各有分工：
 *
 *   ~/vico/agents/{agent-id}/
 *   ├── skills/     # 个人技能：SKILL.md 目录约定，前段注入清单，正文由 skill_read 读取
 *   └── memory/     # 个人长期记忆：MEMORY.md 前 N 行注入，其余由模型按需读取
 *   （主页根下的其它文件：便签、草稿等，由模型自行管理）
 *
 * 职责只有「告知」：把「有什么、在哪、归谁、怎么用」讲清楚，不代读内容。
 * - 技能的实际读取走 `skill_read`（registry 在 AgentFactory.createIfAbsent 挂了动态来源，每次调用自行刷新）；
 * - 记忆的读取由模型在需要时用 `read` / `write` / `edit` 工具按绝对路径操作。
 *
 * 三个 section 各自独立注册（`agent-home` / `agent-skills` / `agent-memory`），
 * 无内容的部分不写 section，避免系统提示词里出现空标题。
 */
import { homedir } from 'node:os';
import { Priority, type ContextProcessor, type ModelRequestContext } from '@vico/context';
import type { Skill } from '@vico/skill';
import type { Next } from '@vico/utils';
import { expandHome } from '../lib/path.js';
import { agentSkillsDir, loadAgentSkills } from './agent-skill-loader.js';
import {
  agentMemoryDir,
  loadAgentMemory,
  MAX_INJECT_LINES,
  type AgentMemorySnapshot,
} from './agent-memory-loader.js';

/** Agent 个人主页根目录（`~` 形式，供提示词展示） */
export function agentHomePath(agentId: string): string {
  return `~/vico/agents/${agentId}`;
}

/** 个人技能加载函数（可注入，便于测试） */
export type AgentSkillLoader = (agentId: string) => Promise<Skill[]>;

/** 个人记忆加载函数（可注入，便于测试） */
export type AgentMemoryLoader = (agentId: string) => Promise<AgentMemorySnapshot | null>;

export class AgentPersonalProcessor implements ContextProcessor {
  readonly name = 'agent-personal';
  /** 紧跟基础系统提示词（HIGH - 100）之后：先立身份与权限边界，再叠加具体清单 */
  readonly priority = Priority.HIGH - 80;

  constructor(
    private readonly loader: AgentSkillLoader = loadAgentSkills,
    private readonly memoryLoader: AgentMemoryLoader = loadAgentMemory,
  ) {}

  async handle(ctx: ModelRequestContext, next: Next): Promise<void> {
    const agentId = ctx.agent.id;
    if (!agentId) {
      await next();
      return;
    }

    const [personal, memory] = await Promise.all([
      this.loadSkills(agentId),
      this.loadMemory(agentId),
    ]);

    this.registerHomeSection(ctx, agentId);

    if (personal.length > 0) {
      ctx.systemPrompt.registerSection('agent-skills', [
        '## Your personal skills',
        `These skills live in your personal home directory \`${agentSkillsDir(agentId)}\` and belong to you alone — ` +
          'you may add, edit, or delete them there.',
        ...personal.map((s) => `- ${s.name}: ${s.description}`),
        'Load a skill with `skill_read` before applying it.',
      ]);
    }

    if (memory) {
      ctx.systemPrompt.registerSection('agent-memory', this.renderMemory(memory));
    }

    await next();
  }

  /**
   * 注册 `agent-home` section：主页定位、写权限边界、各子目录的分工。
   *
   * @param ctx - 模型请求上下文
   * @param agentId - Agent id
   */
  private registerHomeSection(ctx: ModelRequestContext, agentId: string): void {
    const home = expandHome(agentHomePath(agentId));

    ctx.systemPrompt.registerSection('agent-home', [
      '## Your personal home',
      `Your personal home directory is \`${agentHomePath(agentId)}\` (absolute path: \`${home}\`). ` +
        'It is your own space, separate from every other agent.',
      `- \`${home}/skills\` is your personal skill directory: skills stored there belong to you alone.`,
      `- \`${home}/memory\` is your long-term memory directory: notes and facts you keep across conversations.`,
      'You have write permission for everything under your home — you may create, edit, move, or delete ' +
        'files and directories there, including `skills/` and `memory/`.',
      '- Keep your personal notes, scratch files, and self-authored skills inside your home. ' +
        "Do not modify other agents' home directories or unrelated shared paths unless the user explicitly asks you to.",
    ]);
  }

  /**
   * 加载个人技能；目录不可读等异常降级为「无个人技能」，不阻断对话。
   *
   * @param agentId - Agent id
   * @returns 个人技能列表
   */
  private async loadSkills(agentId: string): Promise<Skill[]> {
    try {
      return await this.loader(agentId);
    } catch {
      return [];
    }
  }

  /**
   * 加载个人记忆；异常或目录为空时降级为 null，不阻断对话。
   *
   * @param agentId - Agent id
   * @returns 记忆快照或 null
   */
  private async loadMemory(agentId: string): Promise<AgentMemorySnapshot | null> {
    try {
      return await this.memoryLoader(agentId);
    } catch {
      return null;
    }
  }

  /**
   * 渲染 `agent-memory` section 的各行。
   *
   * 主记忆文件固定只展示前 {@link MAX_INJECT_LINES} 行：超出时明确告知剩余行数与绝对路径，
   * 由模型自己按需读取；文件过大或不可读时只给出路径与原因，不把内容读入上下文。
   *
   * @param memory - 记忆快照
   * @returns 提示词片段（按行）
   */
  private renderMemory(memory: AgentMemorySnapshot): string[] {
    const lines: string[] = [
      '## Your personal memory',
      `\`${memory.dir}\` is your long-term memory directory (absolute path: \`${memory.absoluteDir}\`). ` +
        'The files there belong to you alone and persist across conversations — read and maintain them freely ' +
        'with the `read`, `write`, and `edit` tools.',
    ];

    if (memory.excerpt) {
      lines.push('', '### MEMORY.md', '', memory.excerpt);

      if (memory.truncated) {
        lines.push(
          '',
          `\`MEMORY.md\` has ${memory.totalLines} lines; only the first ${MAX_INJECT_LINES} are shown above. ` +
            `Read the rest at \`${memory.absoluteFile}\` when you need it.`,
        );
      }
    } else if (memory.skipped === 'too-large') {
      lines.push(
        '',
        `\`MEMORY.md\` is ${Math.round(memory.bytes / 1024)} KB and was not inlined because of the size limit. ` +
          `Read it at \`${memory.absoluteFile}\` and page through it with the \`read\` tool's offset/limit when you need it.`,
      );
    } else if (memory.hasMemoryFile) {
      lines.push(
        '',
        `\`MEMORY.md\` could not be loaded as text; open \`${memory.absoluteFile}\` directly if you need it.`,
      );
    }

    if (memory.others.length > 0) {
      lines.push(
        '',
        `Other files in your memory directory: ${memory.others.map((name) => `\`${name}\``).join(', ')} — ` +
          'read them with the `read` tool when relevant.',
      );
    }

    return lines;
  }
}