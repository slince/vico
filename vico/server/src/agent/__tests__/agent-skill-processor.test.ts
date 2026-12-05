// @vico/server - AgentSkillProcessor 测试（个人技能提示词与 skill 工具覆盖）

import { describe, expect, it, vi } from 'vitest';
import { PromptSectionBuilder, ToolRegistry, type ModelRequestContext } from '@vico/context';
import type { Skill } from '@vico/skill';
import { AgentSkillProcessor } from '../agent-skill-processor.js';

/** 构造 Skill */
function makeSkill(name: string, description = `${name} desc`): Skill {
  return {
    name,
    description,
    instructions: `${name} instructions`,
    path: `/tmp/${name}`,
    source: 'local',
    userInvocable: true,
    references: [],
    scripts: [],
    assets: [],
  };
}

/** 构造处理器所需的最小上下文 */
function makeContext(agentId: string, boundSkills: Skill[]): ModelRequestContext {
  return {
    agent: { id: agentId, name: 'tester', systemPrompt: '', temperature: 0.7, maxSteps: 10, skills: boundSkills },
    systemPrompt: new PromptSectionBuilder(),
    tools: new ToolRegistry([]),
  } as unknown as ModelRequestContext;
}

describe('AgentSkillProcessor', () => {
  it('注入个人技能目录提示词并重建 skill 工具', async () => {
    const processor = new AgentSkillProcessor(async () => [makeSkill('personal')]);
    const ctx = makeContext('agent-1', [makeSkill('bound')]);

    await processor.handle(ctx, async () => {});

    const section = ctx.systemPrompt.getSection('agent-skills')?.content ?? '';
    expect(section).toContain('~/vico/agents/agent-1/skills');
    expect(section).toContain('personal');
    expect(ctx.tools.has('skill_list')).toBe(true);
    expect(ctx.tools.has('skill_read')).toBe(true);
  });

  it('个人技能优先于同名绑定技能', async () => {
    const processor = new AgentSkillProcessor(async () => [makeSkill('dup', 'personal version')]);
    const ctx = makeContext('agent-1', [makeSkill('dup', 'bound version')]);

    await processor.handle(ctx, async () => {});

    const list = ctx.tools.get('skill_list');
    const result = (await list!.execute({ args: {} } as never, {} as never)) as {
      skills: Array<{ name: string; description: string }>;
    };
    expect(result.skills).toEqual([{ name: 'dup', description: 'personal version' }]);
  });

  it('没有个人技能时放行，不写 section', async () => {
    const processor = new AgentSkillProcessor(async () => []);
    const ctx = makeContext('agent-1', [makeSkill('bound')]);
    const next = vi.fn(async () => {});

    await processor.handle(ctx, next);

    expect(next).toHaveBeenCalledOnce();
    expect(ctx.systemPrompt.hasSection('agent-skills')).toBe(false);
  });

  it('加载失败时降级为空列表并继续', async () => {
    const processor = new AgentSkillProcessor(async () => {
      throw new Error('disk unavailable');
    });
    const ctx = makeContext('agent-1', []);
    const next = vi.fn(async () => {});

    await processor.handle(ctx, next);

    expect(next).toHaveBeenCalledOnce();
    expect(ctx.systemPrompt.hasSection('agent-skills')).toBe(false);
  });
});