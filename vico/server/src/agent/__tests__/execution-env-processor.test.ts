// @vico/server - ExecutionEnvProcessor 测试（告诉模型命令跑在哪个系统上）

import { describe, expect, it } from 'vitest';
import { PromptSectionBuilder, type ModelRequestContext } from '@vico/context';
import { EXECUTION_ENV_METADATA_KEY } from '@vico/utils';
import type { EnvInfo } from '@vico/wire';
import { ExecutionEnvProcessor } from '../execution-env-processor.js';

/** 构造带指定 metadata 的最小上下文 */
function makeContext(metadata?: Record<string, unknown>): ModelRequestContext {
  return {
    agent: { id: 'agent-1', name: 'tester', systemPrompt: '', temperature: 0.7, maxSteps: 10 },
    systemPrompt: new PromptSectionBuilder(),
    session: metadata === undefined ? undefined : { thread: { id: 't1', metadata } },
  } as unknown as ModelRequestContext;
}

/** 构造远端环境信息 */
function makeEnv(overrides: Partial<EnvInfo> = {}): EnvInfo {
  return {
    envId: 'host:mac-mini',
    name: 'mac-mini',
    platform: 'darwin',
    home: '/Users/ubuntu',
    workspaceRoot: '/Users/ubuntu',
    capabilities: ['bash', 'fs'],
    version: '0.1.0',
    ...overrides,
  };
}

/** 取 section 内容 */
function section(ctx: ModelRequestContext): string {
  return ctx.systemPrompt.getSection('execution-env')?.content ?? '';
}

describe('ExecutionEnvProcessor', () => {
  it('未绑定执行环境时按本机平台说明', async () => {
    const ctx = makeContext();
    await new ExecutionEnvProcessor(() => undefined, 'darwin').handle(ctx, () => Promise.resolve());
    expect(section(ctx)).toContain('`darwin`');
    expect(section(ctx)).toContain('this host');
  });

  it('远端环境用上报的 platform 与名称', async () => {
    const ctx = makeContext({ [EXECUTION_ENV_METADATA_KEY]: 'host:mac-mini' });
    const env = makeEnv();
    await new ExecutionEnvProcessor((id) => (id === env.envId ? env : undefined), 'darwin').handle(
      ctx,
      () => Promise.resolve(),
    );
    expect(section(ctx)).toContain('`darwin`');
    expect(section(ctx)).toContain('mac-mini');
    expect(section(ctx)).toContain('not on this host');
  });

  it('非 darwin 的远端如实反映平台，不落回本机', async () => {
    const ctx = makeContext({ [EXECUTION_ENV_METADATA_KEY]: 'host:ubuntu' });
    const env = makeEnv({ envId: 'host:ubuntu', name: 'ubuntu', platform: 'linux' });
    await new ExecutionEnvProcessor((id) => (id === env.envId ? env : undefined), 'darwin').handle(
      ctx,
      () => Promise.resolve(),
    );
    expect(section(ctx)).toContain('`linux`');
    expect(section(ctx)).not.toContain('`darwin`');
  });

  it('环境不在线时不写 section（报错由工具层给）', async () => {
    const ctx = makeContext({ [EXECUTION_ENV_METADATA_KEY]: 'host:gone' });
    await new ExecutionEnvProcessor(() => undefined, 'darwin').handle(ctx, () => Promise.resolve());
    expect(ctx.systemPrompt.hasSection('execution-env')).toBe(false);
  });
});
