/**
 * AgentSkillProcessor — 把 Agent 个人技能目录的目录信息并入本轮提示词。
 *
 * 职责只有「告知」：从 `~/vico/agents/{agent-id}/skills` 加载个人技能，在系统提示词追加
 * `agent-skills` section，说明这些技能的归属与写权限，让模型知道该去调 skill_read。
 *
 * 技能的实际读取不在这里做：`skill_list` / `skill_read` 的 registry 在 AgentFactory.createIfAbsent 里
 * 挂了动态来源（见 lib/utils.ts），每次调用前会自行刷新，因此不存在「工具实例过期」的问题，
 * 处理器也不需要重建工具或改动工具快照。
 */
import { Priority, type ContextProcessor, type ModelRequestContext } from '@vico/context';
import type { Skill } from '@vico/skill';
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

    await next();
  }
}