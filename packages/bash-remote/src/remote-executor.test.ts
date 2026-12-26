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

describe('RemoteCommandExecutor 取消', () => {
  it('abort 后向执行侧发 cancel 并拿到中断结果', async () => {
    const memory = createMemoryPair();
    const client = new WireChannel({ transport: memory.a });
    const server = new WireChannel({ transport: memory.b });

    /** 执行侧挂起的调用：等 cancel 来才 resolve */
    const waiting = new Map<string, () => void>();

    server.register(WIRE_METHODS.bashExec, (_params, context) =>
      new Promise((resolve) => {
        waiting.set(context.id, () =>
          resolve({ stdout: 'partial', stderr: '', exitCode: null, durationMs: 5, cancelled: true }),
        );
      }),
    );
    server.register(WIRE_METHODS.bashCancel, (params) => {
      const { id } = params as { id: string };
      waiting.get(id)?.();
      return { ok: true };
    });

    const controller = new AbortController();
    const executor = new RemoteCommandExecutor({ channel: client });
    const pending = executor.execute(command(), { signal: controller.signal });

    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();

    const result = await pending;
    expect(result.cancelled).toBe(true);
    expect(result.stdout).toBe('partial');
  });

  it('已 abort 的信号不再派发命令', async () => {
    const { executor, client } = setup(() => {
      throw new Error('should not be called');
    });
    const controller = new AbortController();
    controller.abort();

    const result = await executor.execute(command(), { signal: controller.signal });
    expect(result.cancelled).toBe(true);
    expect(client.closed).toBe(false);
  });
});
