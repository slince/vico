import { describe, expect, it, vi } from 'vitest';

import { createMemoryPair, PROTOCOL_VERSION, WireChannel, WireRpcError } from '@vico/wire';
import type { EnvInfo } from '@vico/wire';

import { ExecHub } from '../exec/exec-hub.js';
import type { ExecDeviceManager } from '../exec/exec-device-manager.js';

/** 设备表的替身：只关心 touch 被调用，不做持久化 */
function fakeDevices(): ExecDeviceManager {
  return { touch: vi.fn(async () => undefined) } as unknown as ExecDeviceManager;
}

function fakeLogger() {
  return { info: vi.fn(), warn: vi.fn() };
}

function envOf(envId: string): EnvInfo {
  return {
    envId,
    name: envId,
    platform: 'darwin',
    home: '/Users/me',
    workspaceRoot: '/Users/me/app',
    capabilities: ['bash', 'fs'],
    version: '0.1.0',
  };
}

/** 建一对内存通道，daemon 侧发 hello 走握手 */
function handshake(hub: ExecHub, env: EnvInfo, peer: { deviceId: string; ownerId: string }) {
  const memory = createMemoryPair();
  const accepted = hub.accept(memory.b, peer);
  // 失败路径会 reject，避免未处理拒绝
  accepted.catch(() => undefined);

  const daemon = new WireChannel({ transport: memory.a });
  const reply = daemon.nextControl((frame) => frame.t === 'hello-ok' || frame.t === 'hello-error');
  daemon.sendControl({ t: 'hello', role: 'daemon', version: PROTOCOL_VERSION, env });

  return { accepted, daemon, reply };
}

describe('ExecHub', () => {
  it('握手成功后按归属登记环境，并记录设备最近连上的环境', async () => {
    const devices = fakeDevices();
    const hub = new ExecHub({ devices, logger: fakeLogger() });
    const { accepted, reply } = handshake(hub, envOf('host:mac'), { deviceId: 'd1', ownerId: 'u1' });

    await expect(reply).resolves.toMatchObject({ t: 'hello-ok', envId: 'host:mac' });
    await accepted;

    expect(hub.listOnline('u1').map((env) => env.envId)).toEqual(['host:mac']);
    expect(hub.listOnline('u2')).toEqual([]);
    expect(devices.touch).toHaveBeenCalledWith('d1', 'host:mac');
  });

  it('同一 envId 被别的用户占用时拒绝握手', async () => {
    const hub = new ExecHub({ devices: fakeDevices(), logger: fakeLogger() });
    const first = handshake(hub, envOf('host:mac'), { deviceId: 'd1', ownerId: 'u1' });
    await first.reply;
    await first.accepted;

    const second = handshake(hub, envOf('host:mac'), { deviceId: 'd2', ownerId: 'u2' });
    const refused = await second.reply;
    expect(refused).toMatchObject({ t: 'hello-error' });
    if (refused.t === 'hello-error') expect(refused.error.code).toBe('UNAUTHORIZED');

    await expect(second.accepted).rejects.toBeInstanceOf(WireRpcError);
    // 原归属不受影响
    expect(hub.listOnline('u1').map((env) => env.envId)).toEqual(['host:mac']);
  });

  it('同用户重连时允许覆盖自己的旧连接', async () => {
    const hub = new ExecHub({ devices: fakeDevices(), logger: fakeLogger() });
    const first = handshake(hub, envOf('host:mac'), { deviceId: 'd1', ownerId: 'u1' });
    await first.reply;
    await first.accepted;

    const second = handshake(hub, envOf('host:mac'), { deviceId: 'd1', ownerId: 'u1' });
    await expect(second.reply).resolves.toMatchObject({ t: 'hello-ok' });

    // 旧连接关闭不得把新连接摘掉
    first.daemon.close();
    expect(hub.listOnline('u1').map((env) => env.envId)).toEqual(['host:mac']);
  });

  it('缺少设备身份时拒绝握手', async () => {
    const hub = new ExecHub({ devices: fakeDevices(), logger: fakeLogger() });
    const memory = createMemoryPair();
    const accepted = hub.accept(memory.b, {}).catch((error: unknown) => error);
    const daemon = new WireChannel({ transport: memory.a });
    const reply = daemon.nextControl((frame) => frame.t === 'hello-error');
    daemon.sendControl({ t: 'hello', role: 'daemon', version: PROTOCOL_VERSION, env: envOf('host:x') });

    if ((await reply).t === 'hello-error') {
      expect(((await reply) as { error: { code: string } }).error.code).toBe('UNAUTHORIZED');
    }
    await accepted;
  });
});
