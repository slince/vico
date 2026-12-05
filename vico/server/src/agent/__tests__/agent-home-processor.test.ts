// @vico/server - AgentHomeProcessor 测试（个人主页路径与写权限提示词注入）

import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PromptSectionBuilder, type ModelRequestContext } from '@vico/context';
import { AgentHomeProcessor } from '../agent-home-processor.js';

/** 构造只含处理器所需字段的最小上下文 */
function makeContext(agentId: string): ModelRequestContext {
  return {
    agent: { id: agentId, name: 'tester', systemPrompt: '', temperature: 0.7, maxSteps: 10 },
    systemPrompt: new PromptSectionBuilder(),
  } as unknown as ModelRequestContext;
}

describe('AgentHomeProcessor', () => {
  it('注入以 agent id 命名的个人主页与个人 skill 目录', async () => {
    const ctx = makeContext('agent-42');
    await new AgentHomeProcessor().handle(ctx, async () => {});

    const content = ctx.systemPrompt.getSection('agent-home')?.content ?? '';
    const home = join(homedir(), 'vico', 'agents', 'agent-42');

    expect(content).toContain('~/vico/agents/agent-42');
    expect(content).toContain(home);
    expect(content).toContain(`${home}/skills`);
    expect(content).toContain('write permission');
  });

  it('下一层处理器仍被放行', async () => {
    const ctx = makeContext('agent-42');
    let called = false;
    await new AgentHomeProcessor().handle(ctx, async () => {
      called = true;
    });
    expect(called).toBe(true);
  });

  it('agent id 缺失时不写入 section', async () => {
    const ctx = makeContext('');
    await new AgentHomeProcessor().handle(ctx, async () => {});
    expect(ctx.systemPrompt.hasSection('agent-home')).toBe(false);
  });
});