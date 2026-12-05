/**
 * AgentSkillProcessor — 把 Agent 个人技能目录并入本轮上下文。
 *
 * 每轮 turn 开始时（处理器在 tools 快照之前执行）：
 * 1. 从 `~/vico/agents/{agent-id}/skills` 加载个人技能（见 agent-skill-loader）；
 * 2. 在系统提示词追加 `agent-skills` section，告知模型这些技能存在且归自己所有、可增删改；
 * 3. 用「绑定技能 + 个人技能（同名以个人为准）」重建 skill_list / skill_read 并覆盖注册表，
 *    使本轮新出现的个人技能立刻可被读取。
 *
 * 个人技能为空时完全放行，不改变默认管道行为。
 */
import { Priority, type ContextProcessor, type ModelRequestContext } from '@vico/context';
import { createSkillTools, type Skill } from '@vico/skill';
import type { Next } from '@vico/utils';
import { agentSkillsDir, loadAgentSkills } from './agent-skill-loader.js';

/** 个人技能加载函数（可注入，便于测试） */
export type AgentSkillLoader = (agentId: string) => Promise<Skill[]>;

export class AgentSkillProcessor implements ContextProcessor {
  readonly name = 'agent-skill';
  /** 晚于 SkillProcessor（HIGH）执行：静态技能目录先注册，个人技能再叠加 */
  readonly priority = Priority.HIGH - 90;

  constructor(private readonly loader: AgentSkillLoader = loadAgentSkills) {}

  async handle(ctx: ModelRequestContext, next: Next): Promise<void> {
    const agentId = ctx.agent.id;
    if (!agentId) {
      await next();
      return;
    }

    let personal: Skill[] = [];
    try {
      personal = await this.loader(agentId);
    } catch {
      // 个人技能目录不可读等异常不应阻断对话，降级为「无个人技能」
      personal = [];
    }

    if (personal.length === 0) {
      await next();
      return;
    }

    ctx.systemPrompt.registerSection('agent-skills', [
      '## Your personal skills',
      `These skills live in your personal home directory \`${agentSkillsDir(agentId)}\` and belong to you alone — ` +
        'you may add, edit, or delete them there.',
      ...personal.map((s) => `- ${s.name}: ${s.description}`),
      'Load a skill with `skill_read` before applying it.',
    ]);

    // 绑定技能为底，个人技能覆盖同名项；重建后覆盖本轮工具快照里的 skill_list / skill_read
    const merged = new Map<string, Skill>();
    for (const skill of ctx.agent.skills ?? []) merged.set(skill.name, skill);
    for (const skill of personal) merged.set(skill.name, skill);

    for (const tool of createSkillTools([...merged.values()])) {
      ctx.tools.add(tool);
    }

    await next();
  }
}