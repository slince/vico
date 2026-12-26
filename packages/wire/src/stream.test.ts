import { describe, expect, it } from 'vitest';

import { WireChannel, WireRpcError } from './channel.js';
import { decodeFrame, encodeFrame } from './codec.js';
import { createMemoryPair } from './memory.js';
import type { StreamChunk } from './protocol.js';

/** 建立一对已连通的通道（跳过握手，直接在协议层验证流语义）。 */
function pair(options: { streamWindowBytes?: number } = {}) {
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

/** 等微任务与定时器队列排空（内存传输用 queueMicrotask 投递，ack 又是下一跳）。 */
async function settle(ms = 0) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** 把一块内容压成便于断言的字符串。 */
function describeChunk(chunk: StreamChunk): string {
  return typeof chunk === 'string' ? `text:${chunk}` : `bytes:${Array.from(chunk).join(',')}`;
}

describe('WireChannel 字节流', () => {
  it('一条流按 open → chunk → end 的顺序送达，文本与二进制都支持', async () => {
    const { a, b } = pair();
    const events: string[] = [];

    b.onStream((event) => {
      if (event.type === 'open') events.push(`open:${event.id}`);
      else if (event.type === 'end') events.push(`end:${event.id}`);
      else events.push(describeChunk(event.chunk));
    });

    const stream = a.openStream({ id: 'o1' });
    await stream.write('第一段');
    await stream.write(new Uint8Array([1, 2, 3]));
    stream.end();
    await settle();

    expect(events).toEqual(['open:o1', 'text:第一段', 'bytes:1,2,3', 'end:o1']);
  });

  it('双向各开一条流：输入与输出互不干扰（终端形态）', async () => {
    const { a, b } = pair();
    const fromDaemon: string[] = [];
    const fromClient: string[] = [];

    // 服务端：收输入流、另开一条输出流
    b.onStream((event) => {
      if (event.type === 'chunk' && event.id === 'in') fromClient.push(String(event.chunk));
    });
    a.onStream((event) => {
      if (event.type === 'chunk' && event.id === 'out') fromDaemon.push(String(event.chunk));
    });

    const clientInput = a.openStream({ id: 'in' });
    const daemonOutput = b.openStream({ id: 'out' });

    await clientInput.write('ls\n');
    await daemonOutput.write('total 0\n');
    await daemonOutput.write('drwxr-xr-x\n');
    await settle();

    expect(fromClient).toEqual(['ls\n']);
    expect(fromDaemon).toEqual(['total 0\n', 'drwxr-xr-x\n']);
  });

  it('call + onStream：处理器用 ctx.openStream() 对齐调用 id，res 仍带元数据', async () => {
    const { a, b } = pair();

    b.register('bash.exec', async (_params, ctx) => {
      const out = ctx.openStream();
      await out.write('step 1\n');
      await out.write('step 2\n');
      out.end();
      return { exitCode: 0 };
    });

    const chunks: StreamChunk[] = [];
    const result = await a.call<{ exitCode: number }>('bash.exec', {}, {
      onStream: (chunk) => {
        chunks.push(chunk);
      },
    });

    expect(result).toEqual({ exitCode: 0 });
    expect(chunks).toHaveLength(2);
    expect(String(chunks[0])).toBe('step 1\n');
  });

  it('窗口满了就挂住 write，消费完一块才继续', async () => {
    // 窗口 8 字节、每块 4 字节：最多两块在途
    const { a, b } = pair({ streamWindowBytes: 8 });

    b.register('bulk', async (_params, ctx) => {
      const out = ctx.openStream();
      for (let index = 0; index < 4; index += 1) await out.write('aaaa');
      out.end();
      return 'ok';
    });

    const received: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const call = a.call('bulk', {}, {
      onStream: async (chunk) => {
        received.push(String(chunk));
        await gate; // 卡住消费，ack 就发不出去
      },
    });

    await settle(20);
    // 前两块在消费队列里（未 ack），第三块因窗口不够被挡住
    expect(received).toHaveLength(2);
    await settle(20);
    expect(received).toHaveLength(2);

    release();
    await expect(call).resolves.toBe('ok');
    expect(received).toHaveLength(4);
  });

  it('单块自身大于窗口时照样发出（否则死锁）', async () => {
    const { a, b } = pair({ streamWindowBytes: 8 });
    const payload = new Uint8Array(64).fill(7);

    const stream = a.openStream({ id: 'big' });
    const received: number[] = [];
    b.onStream((event) => {
      if (event.type === 'chunk') received.push((event.chunk as Uint8Array).length);
    });

    await stream.write(payload);
    stream.end();
    await settle();

    expect(received).toEqual([64]);
  });

  it('已 end 的流再 write 同步抛 INTERNAL', () => {
    const { a } = pair();
    const stream = a.openStream({ id: 'done' });
    stream.end();

    expect(() => stream.write('x')).toThrow(WireRpcError);
  });

  it('同名流重复打开抛 INTERNAL', () => {
    const { a } = pair();
    a.openStream({ id: 'dup' });

    expect(() => a.openStream({ id: 'dup' })).toThrow(WireRpcError);
  });

  it('通道关闭时挂起中的 write 以 ENV_OFFLINE 失败', async () => {
    const { a, b } = pair({ streamWindowBytes: 8 });

    // 消费端永远不完成：ack 发不出来，窗口必然被填满
    b.onStream(() => new Promise<void>(() => {}));

    const stream = a.openStream({ id: 'stuck' });
    await stream.write(new Uint8Array(4));
    await stream.write(new Uint8Array(4));
    const pending = stream.write(new Uint8Array(4));
    await settle();

    a.close();
    const error = await pending.catch((e: unknown) => e);
    expect((error as WireRpcError).code).toBe('ENV_OFFLINE');
  });

  it('二进制本体长度与声明不符时关闭连接', async () => {
    const peer = rawPeer();
    const closed: string[] = [];
    peer.channel.onClose((info) => closed.push(info.reason ?? ''));

    peer.channel.onStream(() => {});
    peer.send(encodeFrame({ t: 'stream-open', id: 'x' }));
    await settle();

    peer.send(encodeFrame({ t: 'stream-chunk', id: 'x', len: 5 }));
    peer.send(new Uint8Array([1, 2, 3]));
    await settle();

    expect(peer.channel.closed).toBe(true);
    expect(closed.join()).toContain('length mismatch');
  });

  it('没有长度声明的二进制消息关闭连接', async () => {
    const peer = rawPeer();
    peer.channel.onStream(() => {});

    peer.send(new Uint8Array([1, 2, 3]));
    await settle();

    expect(peer.channel.closed).toBe(true);
  });

  it('没有 open 过的流收到块时关闭连接', async () => {
    const peer = rawPeer();
    peer.channel.onStream(() => {});

    peer.send(encodeFrame({ t: 'stream-chunk', id: 'ghost', text: 'x' }));
    await settle();

    expect(peer.channel.closed).toBe(true);
  });

  it('无进展超时：块一直不来就按 timeoutMs 失败', async () => {
    const { a, b } = pair();

    b.register('stall', (_params, ctx) => {
      ctx.openStream();
      return new Promise((resolve) => setTimeout(() => resolve('late'), 200));
    });

    const error = await a
      .call('stall', {}, { onStream: () => {}, timeoutMs: 20 })
      .catch((e: unknown) => e);

    expect((error as WireRpcError).code).toBe('RPC_TIMEOUT');
  });

  it('有进展时持续续期', async () => {
    const { a, b } = pair();

    b.register('trickle', async (_params, ctx) => {
      const out = ctx.openStream();
      for (let index = 0; index < 4; index += 1) {
        await settle(15);
        await out.write(`块${index}`);
      }
      out.end();
      return 'ok';
    });

    const chunks: string[] = [];
    await expect(
      a.call('trickle', {}, {
        onStream: (chunk) => {
          chunks.push(String(chunk));
        },
        timeoutMs: 40,
      }),
    ).resolves.toBe('ok');
    expect(chunks).toHaveLength(4);
  });
});
