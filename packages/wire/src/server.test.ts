import { describe, expect, it, vi } from 'vitest';

import { WireChannel, WireRpcError } from './channel.js';
import { createMemoryPair } from './memory.js';
import { PROTOCOL_VERSION } from './protocol.js';
import type { EnvInfo, Frame } from './protocol.js';
import { WireServer } from './server.js';

const ENV: EnvInfo = {
  envId: 'macbook',
  name: '我的 MacBook Pro',
  platform: 'darwin',
  home: '/Users/demo',
  workspaceRoot: '/Users/demo/vico',
  capabilities: ['bash', 'fs'],
  version: '0.1.0',
};

/** 手动充当客户端：发 hello 并等握手响应。 */
async function handshake(channel: WireChannel, hello: Extract<Frame, { t: 'hello' }>): Promise<Frame> {
  const reply = channel.nextControl((frame) => frame.t === 'hello-ok' || frame.t === 'hello-error');
  channel.sendControl(hello);
  return reply;
}

describe('WireServer', () => {
  it('版本不一致（旧端）直接拒绝，不进入鉴权', async () => {
    const verify = vi.fn(() => ({ ok: true as const, env: ENV }));
    const server = new WireServer({ verify, handlers: {} });
    const memory = createMemoryPair();
    const accepted = server.accept(memory.b);
    accepted.catch(() => undefined);
    const daemon = new WireChannel({ transport: memory.a });

    const reply = await handshake(daemon, { t: 'hello', role: 'daemon', version: 1, env: ENV });
    expect(reply).toMatchObject({ t: 'hello-error', error: { code: 'PROTOCOL_VERSION' } });
    await expect(accepted).rejects.toBeInstanceOf(WireRpcError);
    expect(verify).not.toHaveBeenCalled();
    expect(server.list()).toEqual([]);
  });

  it('版本区间无交集时下发 PROTOCOL_VERSION 并拒绝连接', async () => {
    const server = new WireServer({ verify: () => ({ ok: true, env: ENV }), handlers: {} });
    const memory = createMemoryPair();
    const accepted = server.accept(memory.b);
    accepted.catch(() => undefined);
    const daemon = new WireChannel({ transport: memory.a });

    const reply = await handshake(daemon, { t: 'hello', role: 'daemon', version: 99 });
    expect(reply).toMatchObject({ t: 'hello-error', error: { code: 'PROTOCOL_VERSION' } });
    await expect(accepted).rejects.toBeInstanceOf(WireRpcError);
    expect(server.list()).toEqual([]);
  });

  it('daemon 握手后按 envId 登记，可被反向调用', async () => {
    const server = new WireServer({ verify: () => ({ ok: true, env: ENV }), handlers: {} });
    const memory = createMemoryPair();

    const accepted = server.accept(memory.b);
    const daemon = new WireChannel({ transport: memory.a, handlers: { 'bash.exec': () => ({ exitCode: 0 }) } });

    const reply = await handshake(daemon, { t: 'hello', role: 'daemon', version: PROTOCOL_VERSION, env: ENV });
    expect(reply).toMatchObject({ t: 'hello-ok', envId: 'macbook' });

    const channel = await accepted;
    expect(server.get('macbook')).toBe(channel);
    expect(server.list().map((env) => env.envId)).toEqual(['macbook']);

    // hub 侧向 daemon 发起调用（反向 RPC，整条链路的关键）
    await expect(channel.call('bash.exec', { cmd: 'ls' })).resolves.toEqual({ exitCode: 0 });
  });

  it('鉴权失败时下发 hello-error 并关闭连接', async () => {
    const server = new WireServer({ verify: () => ({ ok: false, error: { code: 'UNAUTHORIZED', message: 'bad token' } }) });
    const memory = createMemoryPair();

    const accepted = server.accept(memory.b);
    const daemon = new WireChannel({ transport: memory.a });

    const reply = await handshake(daemon, { t: 'hello', role: 'daemon', version: PROTOCOL_VERSION, env: ENV });
    expect(reply).toMatchObject({ t: 'hello-error', error: { code: 'UNAUTHORIZED' } });

    const error = await accepted.catch((e: unknown) => e);
    expect((error as WireRpcError).code).toBe('UNAUTHORIZED');
    expect(server.get('macbook')).toBeUndefined();
  });

  it('daemon 关闭后从注册表移除', async () => {
    const server = new WireServer({ verify: () => ({ ok: true, env: ENV }) });
    const memory = createMemoryPair();

    const accepted = server.accept(memory.b);
    const daemon = new WireChannel({ transport: memory.a });
    await handshake(daemon, { t: 'hello', role: 'daemon', version: PROTOCOL_VERSION, env: ENV });
    await accepted;
    expect(server.get('macbook')).toBeDefined();

    memory.close();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(server.get('macbook')).toBeUndefined();
    expect(server.list()).toEqual([]);
  });
});
