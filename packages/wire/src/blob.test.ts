import { describe, expect, it } from 'vitest';

import { WireChannel, WireRpcError } from './channel.js';
import { decodeFrame, encodeFrame } from './codec.js';
import { createMemoryPair } from './memory.js';
import type { BlobChunk } from './protocol.js';

/** 建立一对已连通的通道（跳过握手，直接在协议层验证载荷语义）。 */
function pair(options: { blobWindowBytes?: number } = {}) {
  const memory = createMemoryPair();
  const a = new WireChannel({ transport: memory.a, ...options });
  const b = new WireChannel({ transport: memory.b, ...options });
  return { a, b };
}

/** 一端是通道、另一端手写帧的脚手架，用来构造坏帧。 */
function rawPeer() {
  const memory = createMemoryPair();
  const channel = new WireChannel({ transport: memory.a });
  const inbound: (string | Uint8Array)[] = [];

  memory.b.onMessage((data) => {
    inbound.push(data);
  });

  return {
    channel,
    inbound,
    send: (data: string | Uint8Array) => memory.b.send(data),
    /** 取出通道发出的第一帧里的调用 id */
    firstRequestId(): string {
      const first = inbound.find((item) => typeof item === 'string');
      if (typeof first !== 'string') throw new Error('no frame yet');
      const decoded = decodeFrame(first);
      if (!decoded.ok) throw new Error('bad frame');
      return decoded.frame.t === 'req' ? decoded.frame.id : '';
    },
  };
}

/** 等微任务队列排空（内存传输用 queueMicrotask 投递）。 */
async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('WireChannel 载荷传输', () => {
  it('一整块二进制原样往返（不 base64、不分块）', async () => {
    const { a, b } = pair();
    const payload = new Uint8Array(256 * 1024).map((_, index) => index % 251);

    b.register('dump', (_params, ctx) => {
      ctx.writeBlob.open({ bytes: payload.length });
      ctx.writeBlob.write(payload);
      ctx.writeBlob.end();
      return { bytes: payload.length };
    });

    const chunks: BlobChunk[] = [];
    const result = await a.callBlob<{ bytes: number }>('dump', {}, {
      onChunk: (chunk) => {
        chunks.push(chunk);
      },
    });

    expect(result).toEqual({ bytes: payload.length });
    expect(chunks).toHaveLength(1);
    const received = chunks[0];
    expect(received).toBeInstanceOf(Uint8Array);
    expect(received).toEqual(payload);
  });

  it('文本块与二进制块按发送顺序交付', async () => {
    const { a, b } = pair();

    b.register('mixed', (_params, ctx) => {
      ctx.writeBlob.open();
      ctx.writeBlob.write('第一段');
      ctx.writeBlob.write(new Uint8Array([1, 2, 3]));
      ctx.writeBlob.write('第二段');
      ctx.writeBlob.end();
      return 'done';
    });

    const order: string[] = [];
    await a.callBlob('mixed', {}, {
      onChunk: (chunk) => {
        order.push(typeof chunk === 'string' ? `text:${chunk}` : `bytes:${chunk.join(',')}`);
      },
    });

    expect(order).toEqual(['text:第一段', 'bytes:1,2,3', 'text:第二段']);
  });

  it('两条载荷调用并发，互不串台', async () => {
    const { a, b } = pair();

    b.register('slow', async (params, ctx) => {
      const { tag } = params as { tag: string };
      ctx.writeBlob.open();
      for (let index = 0; index < 3; index += 1) {
        ctx.writeBlob.write(`${tag}-${index}`);
        // 每块之间让出事件循环，让两条流真的交错
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      ctx.writeBlob.end();
      return tag;
    });

    const left: string[] = [];
    const right: string[] = [];

    await Promise.all([
      a.callBlob('slow', { tag: 'L' }, {
        onChunk: (chunk) => {
          left.push(String(chunk));
        },
      }),
      a.callBlob('slow', { tag: 'R' }, {
        onChunk: (chunk) => {
          right.push(String(chunk));
        },
      }),
    ]);

    expect(left).toEqual(['L-0', 'L-1', 'L-2']);
    expect(right).toEqual(['R-0', 'R-1', 'R-2']);
  });

  it('handler 忘记 end 时通道补发，调用照常成功', async () => {
    const { a, b } = pair();

    b.register('lazy', (_params, ctx) => {
      ctx.writeBlob.open();
      ctx.writeBlob.write('没写 end');
      return 'ok';
    });

    const chunks: string[] = [];
    await expect(
      a.callBlob('lazy', {}, {
        onChunk: (chunk) => {
          chunks.push(String(chunk));
        },
      }),
    ).resolves.toBe('ok');
    expect(chunks).toEqual(['没写 end']);
  });

  it('没声明 blob 的请求里写载荷会报 INTERNAL', async () => {
    const { a, b } = pair();

    b.register('sneaky', (_params, ctx) => {
      ctx.writeBlob.open();
      return 'x';
    });

    const error = await a.call('sneaky').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WireRpcError);
    expect((error as WireRpcError).code).toBe('INTERNAL');
  });

  it('open 之前 write 会报 INTERNAL', async () => {
    const { a, b } = pair();

    b.register('jumpy', (_params, ctx) => {
      ctx.writeBlob.write('too early');
      return 'x';
    });

    const error = await a.callBlob('jumpy', {}, { onChunk: () => {} }).catch((e: unknown) => e);
    expect((error as WireRpcError).code).toBe('INTERNAL');
  });

  it('二进制本体长度与声明不符时关闭连接', async () => {
    const peer = rawPeer();
    const closed: string[] = [];
    peer.channel.onClose((info) => closed.push(info.reason ?? ''));

    void peer.channel.callBlob('x', {}, { onChunk: () => {} }).catch(() => {});
    await flush();

    const id = peer.firstRequestId();
    peer.send(encodeFrame({ t: 'blob-open', id }));
    peer.send(encodeFrame({ t: 'blob-chunk', id, len: 5 }));
    peer.send(new Uint8Array([1, 2, 3]));
    await flush();

    expect(peer.channel.closed).toBe(true);
    expect(closed.join()).toContain('length mismatch');
  });

  it('没有长度声明的二进制消息关闭连接', async () => {
    const peer = rawPeer();
    void peer.channel.callBlob('x', {}, { onChunk: () => {} }).catch(() => {});
    await flush();

    peer.send(new Uint8Array([1, 2, 3]));
    await flush();

    expect(peer.channel.closed).toBe(true);
  });

  it('无进展超时：块一直不来就按 idleTimeoutMs 失败', async () => {
    const { a, b } = pair();

    b.register('stall', (_params, ctx) => {
      ctx.writeBlob.open();
      return new Promise((resolve) => setTimeout(() => resolve('late'), 200));
    });

    const error = await a
      .callBlob('stall', {}, { onChunk: () => {}, idleTimeoutMs: 20 })
      .catch((e: unknown) => e);

    expect((error as WireRpcError).code).toBe('RPC_TIMEOUT');
  });

  it('有进展时持续续期', async () => {
    const { a, b } = pair();

    b.register('trickle', async (_params, ctx) => {
      ctx.writeBlob.open();
      for (let index = 0; index < 4; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 15));
        ctx.writeBlob.write(`块${index}`);
      }
      return 'ok';
    });

    const chunks: string[] = [];
    await expect(
      a.callBlob('trickle', {}, {
        onChunk: (chunk) => {
          chunks.push(String(chunk));
        },
        idleTimeoutMs: 40,
      }),
    ).resolves.toBe('ok');
    expect(chunks).toHaveLength(4);
  });

  it('窗口满了就挂住 write，消费完一块才继续', async () => {
    // 窗口 8 字节、每块 4 字节：最多两块在途
    const { a, b } = pair({ blobWindowBytes: 8 });

    b.register('bulk', async (_params, ctx) => {
      ctx.writeBlob.open();
      for (let index = 0; index < 4; index += 1) await ctx.writeBlob.write('aaaa');
      ctx.writeBlob.end();
      return 'ok';
    });

    const received: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const call = a.callBlob('bulk', {}, {
      onChunk: async (chunk) => {
        received.push(String(chunk));
        await gate; // 卡住消费，ack 就发不出去
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    // 前两块在消费队列里（未 ack），第三块因窗口不够被挡住
    expect(received).toHaveLength(2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(received).toHaveLength(2);

    release();
    await expect(call).resolves.toBe('ok');
    expect(received).toHaveLength(4);
  });

  it('单块自身大于窗口时照样发出（否则死锁）', async () => {
    const { a, b } = pair({ blobWindowBytes: 8 });
    const payload = new Uint8Array(64).fill(7);

    b.register('one', async (_params, ctx) => {
      ctx.writeBlob.open();
      await ctx.writeBlob.write(payload);
      ctx.writeBlob.end();
      return payload.length;
    });

    const sizes: number[] = [];
    await expect(
      a.callBlob('one', {}, {
        onChunk: (chunk) => {
          sizes.push((chunk as Uint8Array).length);
        },
      }),
    ).resolves.toBe(64);
    expect(sizes).toEqual([64]);
  });
});
