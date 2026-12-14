// @vico/server - AgentPersonalProcessor 测试（个人主页 / 技能 / 记忆提示词注入）

import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PromptSectionBuilder, type ModelRequestContext } from '@vico/context';
import type { Skill } from '@vico/skill';
import { agentHomePath } from '../agent-home.js';
import { AgentPersonalProcessor } from '../agent-personal-processor.js';
import type { AgentMemorySnapshot } from '../agent-memory-loader.js';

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

/** 构造记忆快照 */
function makeMemory(overrides: Partial<AgentMemorySnapshot> = {}): AgentMemorySnapshot {
  return {
    dir: '~/vico/agents/agent-1/memory',
    absoluteDir: '/absolute/vico/agents/agent-1/memory',
    absoluteFile: '/absolute/vico/agents/agent-1/memory/MEMORY.md',
    hasMemoryFile: true,
    excerpt: '- likes concise answers',
    totalLines: 1,
    truncated: false,
    bytes: 24,
    others: [],
    ...overrides,
  };
}

/** 构造处理器所需的最小上下文 */
function makeContext(agentId: string): ModelRequestContext {
  return {
    agent: { id: agentId, name: 'tester', systemPrompt: '', temperature: 0.7, maxSteps: 10 },
    systemPrompt: new PromptSectionBuilder(),
  } as unknown as ModelRequestContext;
}

/** 构造带默认空 loader 的处理器 */
function makeProcessor(
  skills: Skill[] = [],
  memory: AgentMemorySnapshot | null = null,
): AgentPersonalProcessor {
  return new AgentPersonalProcessor(
    async () => skills,
    async () => memory,
  );
}

describe('AgentPersonalProcessor', () => {
  it('注入个人主页、技能清单与记忆摘要', async () => {
    const processor = makeProcessor(
      [makeSkill('alpha'), makeSkill('beta')],
      makeMemory(),
    );
    const ctx = makeContext('agent-1');

    await processor.handle(ctx, async () => {});

    const home = ctx.systemPrompt.getSection('agent-home')?.content ?? '';
    const absoluteHome = join(homedir(), 'vico', 'agents', 'agent-1');
    expect(home).toContain(agentHomePath('agent-1'));
    expect(home).toContain(absoluteHome);
    expect(home).toContain(`${absoluteHome}/skills`);
    expect(home).toContain(`${absoluteHome}/memory`);
    expect(home).toContain('write permission');

    const skills = ctx.systemPrompt.getSection('agent-skills')?.content ?? '';
    expect(skills).toContain('~/vico/agents/agent-1/skills');
    expect(skills).toContain('- alpha: alpha desc');
    expect(skills).toContain('- beta: beta desc');
    expect(skills).toContain('skill_read');

    const memory = ctx.systemPrompt.getSection('agent-memory')?.content ?? '';
    expect(memory).toContain('long-term memory');
    expect(memory).toContain('- likes concise answers');
    expect(memory).toContain('/absolute/vico/agents/agent-1/memory');
  });

  it('记忆超出注入行数时提示剩余内容与读取路径', async () => {
    const processor = makeProcessor([], makeMemory({ totalLines: 420, truncated: true }));
    const ctx = makeContext('agent-1');

    await processor.handle(ctx, async () => {});

    const memory = ctx.systemPrompt.getSection('agent-memory')?.content ?? '';
    expect(memory).toContain('has 420 lines');
    expect(memory).toContain('first 200');
    expect(memory).toContain('Read the rest at');
    expect(memory).toContain('/absolute/vico/agents/agent-1/memory/MEMORY.md');
  });

  it('记忆主文件过大时不内联内容，只给出路径', async () => {
    const processor = makeProcessor([], makeMemory({ excerpt: '', bytes: 3 * 1024 * 1024, skipped: 'too-large' }));
    const ctx = makeContext('agent-1');

    await processor.handle(ctx, async () => {});

    const memory = ctx.systemPrompt.getSection('agent-memory')?.content ?? '';
    expect(memory).toContain('was not inlined');
    expect(memory).toContain('3072 KB');
  });

  it('记忆目录中的其它文件会被列出', async () => {
    const processor = makeProcessor([], makeMemory({ others: ['notes.md', 'journal.md'] }));
    const ctx = makeContext('agent-1');

    await processor.handle(ctx, async () => {});

    const memory = ctx.systemPrompt.getSection('agent-memory')?.content ?? '';
    expect(memory).toContain('`notes.md`, `journal.md`');
  });

  it('section 按 home → skills → memory 注册', async () => {
    const processor = makeProcessor([makeSkill('alpha')], makeMemory());
    const ctx = makeContext('agent-1');

    await processor.handle(ctx, async () => {});

    expect(ctx.systemPrompt.render().indexOf('## Your personal home')).toBeLessThan(
      ctx.systemPrompt.render().indexOf('## Your personal skills'),
    );
    expect(ctx.systemPrompt.render().indexOf('## Your personal skills')).toBeLessThan(
      ctx.systemPrompt.render().indexOf('## Your personal memory'),
    );
  });

  it('没有技能与记忆时只注册主页说明', async () => {
    const processor = makeProcessor();
    const ctx = makeContext('agent-1');
    const next = vi.fn(async () => {});

    await processor.handle(ctx, next);

    expect(next).toHaveBeenCalledOnce();
    expect(ctx.systemPrompt.hasSection('agent-home')).toBe(true);
    expect(ctx.systemPrompt.hasSection('agent-skills')).toBe(false);
    expect(ctx.systemPrompt.hasSection('agent-memory')).toBe(false);
  });

  it('两个 loader 失败时降级并继续', async () => {
    const processor = new AgentPersonalProcessor(
      async () => {
        throw new Error('disk unavailable');
      },
      async () => {
        throw new Error('disk unavailable');
      },
    );
    const ctx = makeContext('agent-1');
    const next = vi.fn(async () => {});

    await processor.handle(ctx, next);

    expect(next).toHaveBeenCalledOnce();
    expect(ctx.systemPrompt.hasSection('agent-home')).toBe(true);
    expect(ctx.systemPrompt.hasSection('agent-skills')).toBe(false);
    expect(ctx.systemPrompt.hasSection('agent-memory')).toBe(false);
  });

  it('agent id 缺失时不写入任何 section', async () => {
    const processor = makeProcessor([makeSkill('alpha')], makeMemory());
    const ctx = makeContext('');
    const next = vi.fn(async () => {});

    await processor.handle(ctx, next);

    expect(next).toHaveBeenCalledOnce();
    expect(ctx.systemPrompt.size).toBe(0);
  });
});