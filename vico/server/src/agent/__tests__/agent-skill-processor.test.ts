// @vico/server - AgentSkillProcessor 测试（个人技能目录提示词注入）

import { describe, expect, it, vi } from 'vitest';
import { PromptSectionBuilder, type ModelRequestContext } from '@vico/context';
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
function makeContext(agentId: string): ModelRequestContext {
  return {
    agent: { id: agentId, name: 'tester', systemPrompt: '', temperature: 0.7, maxSteps: 10 },
    systemPrompt: new PromptSectionBuilder(),
  } as unknown as ModelRequestContext;
}

describe('AgentSkillProcessor', () => {
  it('注入个人技能目录提示词', async () => {
    const processor = new AgentSkillProcessor(async () => [makeSkill('alpha'), makeSkill('beta')]);
    const ctx = makeContext('agent-1');

    await processor.handle(ctx, async () => {});

    const section = ctx.systemPrompt.getSection('agent-skills')?.content ?? '';
    expect(section).toContain('~/vico/agents/agent-1/skills');
    expect(section).toContain('- alpha: alpha desc');
    expect(section).toContain('- beta: beta desc');
    expect(section).toContain('skill_read');
  });

  it('没有个人技能时放行，不写 section', async () => {
    const processor = new AgentSkillProcessor(async () => []);
    const ctx = makeContext('agent-1');
    const next = vi.fn(async () => {});

    await processor.handle(ctx, next);

    expect(next).toHaveBeenCalledOnce();
    expect(ctx.systemPrompt.hasSection('agent-skills')).toBe(false);
  });

  it('加载失败时降级为空列表并继续', async () => {
    const processor = new AgentSkillProcessor(async () => {
      throw new Error('disk unavailable');
    });
    const ctx = makeContext('agent-1');
    const next = vi.fn(async () => {});

    await processor.handle(ctx, next);

    expect(next).toHaveBeenCalledOnce();
    expect(ctx.systemPrompt.hasSection('agent-skills')).toBe(false);
  });
});