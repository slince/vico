/**
 * 远程执行环境通道 —— daemon 的入站 WebSocket。
 *
 * 与 `terminal.ts` 走同一条升级链路（`upgradeWebSocket` → Hono 路由 → `wss.handleUpgrade`），
 * 区别只有鉴权方式：daemon 没有浏览器 cookie，带的是设备 token。因此：
 *
 * 1. `/api/v1/*` 的 session 守卫对这条路径放行（见 `app.ts`）；
 * 2. 设备 token 在**前置中间件**里校验：中间件返回 401 时路由处理器不会执行，
 *    升级请求就没人认领，hono 会用该状态码直接拒绝升级 —— 连接根本不会建立；
 * 3. 校验通过的身份交给 hub，由它在握手阶段做 envId 归属绑定。
 *
 * `accept()` 内部要等 daemon 的 `hello` 帧，所以不能在 `onOpen` 里 await
 * （会阻塞 hono 的帧派发），只能 fire-and-forget 并接住错误。
 */
import type { Hono } from 'hono';
import type { UpgradeWebSocket } from 'hono/ws';
import type WebSocket from 'ws';

import { webSocketTransport } from '@vico/wire';

import type { Variables } from '../../index.js';
import { getContainer } from '../../container.js';
import type { ExecDeviceAuth } from '../../services/exec/exec-device-manager.js';

type UpgradeWebSocketFn = UpgradeWebSocket;

/** 从请求头取 Bearer token。 */
function bearerOf(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1];
}

/**
 * 注册执行环境通道路由。
 *
 * @param app - Hono 应用实例
 * @param upgradeWebSocket - @hono/node-server 提供的升级助手
 */
export function execChannelRoutes(
  app: Hono<{ Variables: Variables }>,
  upgradeWebSocket: UpgradeWebSocketFn,
) {
  /** 设备 token 鉴权：失败即在这里断掉，不进入升级 */
  app.use('/api/v1/exec/channel', async (c, next) => {
    const token = bearerOf(c.req.header('authorization'));
    if (!token) return c.json({ error: 'Missing device token' }, 401);

    const auth = await getContainer().get('execDeviceManager').authenticate(token);
    if (!auth) return c.json({ error: 'Invalid device token' }, 401);

    c.set('execPeer', auth);
    return next();
  });

  app.get(
    '/api/v1/exec/channel',
    upgradeWebSocket((c) => {
      // 中间件保证这里一定有值；类型上仍可能 undefined，兜底直接关闭连接
      const auth = c.get('execPeer') as ExecDeviceAuth | undefined;
      if (!auth) {
        return {
          onOpen(_evt, ws) {
            ws.close(1008, 'unauthorized');
          },
        };
      }

      return {
        onOpen(_evt, ws) {
          const container = getContainer();
          // hono 暴露的是原始 ws 对象，wire 只认它的收发与关闭事件
          void container
            .get('execHub')
            .accept(webSocketTransport(ws.raw as unknown as WebSocket), {
              deviceId: auth.deviceId,
              ownerId: auth.ownerId,
            })
            .catch((error: unknown) => {
              // 失败原因已经通过 hello-error 告知对端，这里只记账
              container
                .get('logger')
                .warn({ err: error, deviceId: auth.deviceId }, 'Exec channel handshake failed');
            });
        },
      };
    }),
  );
}
