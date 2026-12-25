import { describe, expect, it } from 'vitest';

import { WireChannel, WireRpcError } from './channel.js';
import { createMemoryPair } from './memory.js';

/** 建立一对已连通的通道（跳过握手，直接在协议层验证 RPC 语义）。 */
function pair(maxInflight?: number) {
  const memory = createMemoryPair();
  const a = new WireChannel({ transport: memory.a, ...(maxInflight ? { maxInflight } : {}) });
  const b = new WireChannel({ transport: memory.b, ...(maxInflight ? { maxInflight } : {}) });
  return { a, b, memory };
}

describe('WireChannel', () => {
  it('把请求路由到对端处理器并带回结果', async () => {
    const { a, b } = pair();
    b.register('add', (params) => {
      const { x, y } = params as { x: number; y: number };
      return x + y;
    });

    await expect(a.call('add', { x: 2, y: 3 })).resolves.toBe(5);
  });

  it('双端对称：接受连接的一方也能发起请求', async () => {
    const { a, b } = pair();
    a.register('echo', (params) => params);

    // b 是「服务端」也会发 req，这正是 hub→daemon 反向调用的形态
    await expect(b.call('echo', { hello: 'world' })).resolves.toEqual({ hello: 'world' });
  });

  it('保留处理器抛出的错误码', async () => {
    const { a, b } = pair();
    b.register('boom', () => {
      throw new WireRpcError({ code: 'OUTSIDE_WORKSPACE', message: 'path escapes workspace' });
    });

    const error = await a.call('boom').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WireRpcError);
    expect((error as WireRpcError).code).toBe('OUTSIDE_WORKSPACE');
  });

  it('普通 Error 归一化为 INTERNAL 且保留消息', async () => {
    const { a, b } = pair();
    b.register('boom', () => {
      throw new Error('kaboom');
    });

    const error = await a.call('boom').catch((e: unknown) => e);
    expect((error as WireRpcError).code).toBe('INTERNAL');
    expect((error as WireRpcError).message).toBe('kaboom');
  });

  it('未知方法返回 UNKNOWN_METHOD', async () => {
    const { a } = pair();

    const error = await a.call('nope').catch((e: unknown) => e);
    expect((error as WireRpcError).code).toBe('UNKNOWN_METHOD');
  });

  it('超时的调用以 RPC_TIMEOUT 拒绝', async () => {
    const { a, b } = pair();
    b.register('slow', () => new Promise((resolve) => setTimeout(resolve, 200)));

    const error = await a.call('slow', undefined, { timeoutMs: 20 }).catch((e: unknown) => e);
    expect((error as WireRpcError).code).toBe('RPC_TIMEOUT');
  });

  it('关闭通道时在途调用以 ENV_OFFLINE 拒绝', async () => {
    const { a, b, memory } = pair();
    b.register('hang', () => new Promise(() => undefined));

    const pending = a.call('hang').catch((e: unknown) => e);
    memory.close();

    const error = await pending;
    expect((error as WireRpcError).code).toBe('ENV_OFFLINE');
  });

  it('超过 maxInflight 时排队而不是直接失败', async () => {
    const { a, b } = pair(1);
    let running = 0;
    let peak = 0;
    b.register('work', async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 10));
      running -= 1;
      return 'ok';
    });

    const results = await Promise.all([a.call('work'), a.call('work'), a.call('work')]);

    expect(results).toEqual(['ok', 'ok', 'ok']);
    // 串行化后同一时刻只有一个在跑
    expect(peak).toBe(1);
  });

  it('自动回应 ping', async () => {
    const { a } = pair();
    // 由 a 发起 ping，pong 回到 a
    const pong = a.nextControl((frame) => frame.t === 'pong');

    a.sendControl({ t: 'ping' });

    await expect(pong).resolves.toEqual({ t: 'pong' });
  });
});
