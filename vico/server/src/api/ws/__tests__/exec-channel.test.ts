import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { upgradeWebSocket } from '@hono/node-server';
import { WebSocketServer } from 'ws';

import { connectWire } from '@vico/wire/client';
import type { EnvInfo } from '@vico/wire';

import type { Variables } from '../../../index.js';
import { ExecHub } from '../../../services/exec/exec-hub.js';
import type { ExecDeviceManager } from '../../../services/exec/exec-device-manager.js';

/**
 * 假容器：只提供执行通道需要的三个 token。
 *
 * 用 `vi.mock` 替换模块级单例，而不是拉起整个 bootstrap —— 这个测试要验证的是
 * 「hono 的 upgrade 链路 + 设备 token 鉴权 + hub 握手」三者的接缝，不是业务装配。
 */
const hub = new ExecHub({
  devices: { touch: vi.fn(async () => undefined) } as unknown as ExecDeviceManager,
  logger: { info: vi.fn(), warn: vi.fn() },
});

const fakeContainer = {
  get: (token: string) => {
    if (token === 'execHub') return hub;
    if (token === 'logger') return { info: vi.fn(), warn: vi.fn() };
    if (token === 'execDeviceManager') {
      return {
        authenticate: async (value: string) =>
          value === 'good-token' ? { deviceId: 'd1', ownerId: 'u1' } : undefined,
      };
    }
    throw new Error(`unexpected token: ${token}`);
  },
};

vi.mock('../../../container.js', () => ({ getContainer: () => fakeContainer }));

const { execChannelRoutes } = await import('../exec-channel.js');

const env: EnvInfo = {
  envId: 'host:test',
  name: 'Test Mac',
  platform: 'darwin',
  home: '/Users/me',
  workspaceRoot: '/Users/me/app',
  capabilities: ['bash', 'fs'],
  version: '0.1.0',
};

let port = 0;
let closing: (() => void) | undefined;

beforeAll(async () => {
  const app = new Hono<{ Variables: Variables }>();
  execChannelRoutes(app, upgradeWebSocket);

  const wss = new WebSocketServer({ noServer: true });
  await new Promise<void>((resolve) => {
    const server = serve(
      { fetch: app.fetch, port: 0, hostname: '127.0.0.1', websocket: { server: wss } },
      (info) => {
        port = info.port;
        resolve();
      },
    );
    closing = () => {
      wss.close();
      server.close();
    };
  });
});

afterAll(() => {
  hub.closeAll();
  closing?.();
});

/** 拼出通道 URL。 */
function channelUrl(): string {
  return `ws://127.0.0.1:${port}/api/v1/exec/channel`;
}

describe('exec channel 升级链路', () => {
  it('有效设备 token 升级成功，并在 hub 注册为该用户的环境', async () => {
    const channel = await connectWire({
      url: channelUrl(),
      role: 'daemon',
      token: 'good-token',
      env,
    });

    expect(hub.listOnline('u1').map((item) => item.envId)).toEqual(['host:test']);

    channel.close();
  });

  it('缺少 token 时拒绝升级', async () => {
    await expect(
      connectWire({ url: channelUrl(), role: 'daemon', env }),
    ).rejects.toBeTruthy();
  });

  it('无效 token 时拒绝升级', async () => {
    await expect(
      connectWire({ url: channelUrl(), role: 'daemon', token: 'bad-token', env }),
    ).rejects.toBeTruthy();
  });
});
