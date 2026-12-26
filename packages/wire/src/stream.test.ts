// @vico/wire - 流式调用测试：分块顺序、背压、消费端出错、取消与无进展超时

import { describe, expect, it } from 'vitest';

import { WireChannel, WireRpcError } from './channel.js';
import { createMemoryPair } from './memory.js';

/** 造一对已连通的通道：a 是调用方，b 是被调方 */
function pair(options: { windowBytes?: number } = {}) {
  const memory = createMemoryPair();
  const caller = new WireChannel({
    transport: memory.a,
    ...(options.windowBytes !== undefined ? { streamWindowBytes: options.windowBytes } : {}),
  });
  const callee = new WireChannel({ transport: memory.b });
  return { caller, callee };
}

describe('callStream', () => {
  it('分块按序到达，最终 res 带回结果', async () => {
    const { caller, callee } = pair();
    callee.register('echo.stream', async (params, ctx) => {
      const { parts } = params as { parts: string[] };
      for (const part of parts) await ctx.emit(part);
      return { parts: parts.length };
    });

    const seen: string[] = [];
    const result = await caller.callStream<{ parts: number }>(
      'echo.stream',
      { parts: ['a', 'b', 'c'] },
      { onChunk: (chunk) => void seen.push(chunk.text) },
    );

    expect(seen).toEqual(['a', 'b', 'c']);
    expect(result).toEqual({ parts: 3 });
  });

  it('区分 stdout / stderr 与 seq', async () => {
    const { caller, callee } = pair();
    callee.register('mixed.stream', async (_params, ctx) => {
      await ctx.emit('out', { stream: 'stdout' });
      await ctx.emit('err', { stream: 'stderr' });
      return null;
    });

    const chunks: { seq: number; stream: string; text: string }[] = [];
    await caller.callStream('mixed.stream', {}, {
      onChunk: (chunk) => void chunks.push({ seq: chunk.seq, stream: chunk.stream, text: chunk.text }),
    });

    expect(chunks).toEqual([
      { seq: 0, stream: 'stdout', text: 'out' },
      { seq: 1, stream: 'stderr', text: 'err' },
    ]);
  });

  it('窗口很小时靠 ack 放行，不丢块也不死锁', async () => {
    // 窗口 16 字节、每块 8 字节：被调方必须等 ack 才能继续推
    const { caller, callee } = pair({ windowBytes: 16 });
    callee.register('burst.stream', async (_params, ctx) => {
      for (let i = 0; i < 20; i += 1) await ctx.emit('12345678');
      return 'done';
    });

    const seen: string[] = [];
    const result = await caller.callStream<string>('burst.stream', {}, {
      onChunk: (chunk) => void seen.push(chunk.text),
    });

    expect(seen).toHaveLength(20);
    expect(result).toBe('done');
  });

  it('消费端抛错时通知对面收尾，最终 res 仍会回来', async () => {
    const { caller, callee } = pair({ windowBytes: 64 });
    let abortedSeen = false;
    callee.register('fail.stream', async (_params, ctx) => {
      for (let i = 0; i < 10; i += 1) {
        try {
          await ctx.emit('x'.repeat(32));
        } catch (error) {
          abortedSeen = error instanceof WireRpcError && error.code === 'CANCELLED';
          return { aborted: true };
        }
      }
      return { aborted: false };
    });

    let count = 0;
    const result = await caller.callStream<{ aborted: boolean }>('fail.stream', {}, {
      onChunk: () => {
        count += 1;
        if (count === 1) throw new Error('consumer blew up');
      },
    });

    expect(result).toEqual({ aborted: true });
    expect(abortedSeen).toBe(true);
  });

  it('一直没进展时按无进展超时失败', async () => {
    const { caller, callee } = pair();
    callee.register('silent.stream', () => new Promise(() => undefined));

    await expect(
      caller.callStream('silent.stream', {}, { onChunk: () => undefined, idleTimeoutMs: 50 }),
    ).rejects.toMatchObject({ code: 'RPC_TIMEOUT' });
  });

  it('有进展就一直续期，不会被无进展超时误杀', async () => {
    const { caller, callee } = pair();
    callee.register('slow.stream', async (_params, ctx) => {
      for (let i = 0; i < 5; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        await ctx.emit(`tick${i}`);
      }
      return 'ok';
    });

    const seen: string[] = [];
    const result = await caller.callStream<string>('slow.stream', {}, {
      onChunk: (chunk) => void seen.push(chunk.text),
      idleTimeoutMs: 60,
    });

    expect(seen).toEqual(['tick0', 'tick1', 'tick2', 'tick3', 'tick4']);
    expect(result).toBe('ok');
  });

  it('非流式请求里 emit 直接报错', async () => {
    const { caller, callee } = pair();
    callee.register('plain.call', async (_params, ctx) => {
      await ctx.emit('nope');
      return 'unreachable';
    });

    await expect(caller.call('plain.call', {})).rejects.toMatchObject({
      code: 'INTERNAL',
      message: expect.stringContaining('non-stream'),
    });
  });

  it('二进制分块走 base64，消费端拿回原始字节长度', async () => {
    const { caller, callee } = pair();
    callee.register('bin.stream', async (_params, ctx) => {
      await ctx.emit(new Uint8Array([0, 1, 2, 250, 255]));
      return null;
    });

    const chunks: { text: string; encoding: string }[] = [];
    await caller.callStream('bin.stream', {}, {
      onChunk: (chunk) => void chunks.push({ text: chunk.text, encoding: chunk.encoding }),
    });

    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.encoding).toBe('base64');
    expect(Buffer.from(chunks[0]!.text, 'base64')).toEqual(Buffer.from([0, 1, 2, 250, 255]));
  });
});
