import { describe, expect, it } from 'vitest';

import type { Command } from '@vico/bash';
import { createMemoryPair, WireChannel, WireRpcError, WIRE_METHODS } from '@vico/wire';
import type { BashExecParams, BashExecResult } from '@vico/wire';

import { RemoteCommandExecutor } from './remote-executor.js';

/** 构造一条最小命令。 */
function command(overrides: Partial<Command> = {}): Command {
  return { raw: 'ls -la', segments: [], timeout: 30_000, ...overrides };
}

/** 建一对通道，executor 挂在 a，执行侧处理器挂在 b。 */
function setup(
  handler: (params: BashExecParams) => BashExecResult | Promise<BashExecResult>,
  options?: { maxOutputBytes?: number },
) {
  const memory = createMemoryPair();
  const client = new WireChannel({ transport: memory.a });
  const server = new WireChannel({ transport: memory.b });
  server.register(WIRE_METHODS.bashExec, (params) => handler(params as BashExecParams));
  const executor = new RemoteCommandExecutor({
    channel: client,
    ...(options?.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
  });
  return { executor, memory, server, client };
}

describe('RemoteCommandExecutor', () => {
  it('把命令字段透传过去并还原结果', async () => {
    let received: BashExecParams | undefined;
    const { executor } = setup((params) => {
      received = params;
      return { stdout: 'a\nb', stderr: '', exitCode: 0, durationMs: 12 };
    });

    const result = await executor.execute(command({ cwd: '/tmp', env: { A: '1' }, timeout: 1234 }));

    expect(received).toEqual({ cmd: 'ls -la', cwd: '/tmp', env: { A: '1' }, timeoutMs: 1234 });
    expect(result).toEqual({ stdout: 'a\nb', stderr: '', exitCode: 0, durationMs: 12 });
  });

  it('超过上限的输出被截断并标记', async () => {
    const { executor } = setup(
      () => ({ stdout: 'x'.repeat(4096), stderr: '', exitCode: 0, durationMs: 1 }),
      { maxOutputBytes: 256 },
    );

    const result = await executor.execute(command());

    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.stdout, 'utf8')).toBeLessThan(4096);
    expect(result.stdout).toContain('已省略');
  });

  it('执行侧超时映射为 timedOut 而不是抛错', async () => {
    const memory = createMemoryPair();
    const client = new WireChannel({ transport: memory.a });
    const server = new WireChannel({ transport: memory.b });
    server.register(WIRE_METHODS.bashExec, () => {
      throw new WireRpcError({ code: 'TIMEOUT', message: 'killed after 1s' });
    });

    const result = await new RemoteCommandExecutor({ channel: client }).execute(command());

    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(result.stderr).toBe('killed after 1s');
  });

  it('执行侧拦截映射为 blocked', async () => {
    const memory = createMemoryPair();
    const client = new WireChannel({ transport: memory.a });
    const server = new WireChannel({ transport: memory.b });
    server.register(WIRE_METHODS.bashExec, () => {
      throw new WireRpcError({ code: 'BLOCKED', message: 'dangerous command' });
    });

    const result = await new RemoteCommandExecutor({ channel: client }).execute(command());

    expect(result.blocked).toBe(true);
    expect(result.blockReason).toBe('dangerous command');
  });

  it('连接断开时抛错，不伪装成命令失败', async () => {
    const { executor, memory } = setup(() => new Promise<never>(() => undefined));
    const pending = executor.execute(command());
    memory.close();

    await expect(pending).rejects.toBeInstanceOf(WireRpcError);
  });
});
