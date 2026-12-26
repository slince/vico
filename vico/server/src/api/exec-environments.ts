// @vico/exec-devices - 远程执行环境与设备管理 API

import { Hono } from 'hono';
import { z } from 'zod';

import type { Variables } from '../index.js';
import { getContainer } from '../container.js';
import { getAuthContext } from './helpers.js';

/** 新建设备请求体。 */
const createSchema = z.object({
  name: z.string().trim().min(1, '名称不能为空').max(60, '名称最多 60 个字符'),
});

/**
 * 远程执行环境路由。
 *
 * 这里只管「用户自己有哪些机器、哪台在线」，不负责执行——执行走
 * `/api/v1/exec/channel` 的 WebSocket 反向通道。
 */
export function execEnvironmentRoutes(app: Hono<{ Variables: Variables }>) {
  /**
   * 设备列表 + 在线状态。
   *
   * DB 是设备的事实来源（含已吊销），进程内 hub 只是「此刻谁连着」的快照。
   * 两者按 `last_env_id` 合并：只有当该 envId 确实在 hub 注册表里才算在线。
   */
  app.get('/api/v1/exec/devices', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const container = getContainer();
    const devices = await container.get('execDeviceManager').list(auth.userId);
    const online = new Set(container.get('execHub').listOnline(auth.userId).map((env) => env.envId));

    return c.json(
      devices.map((device) => ({
        ...device,
        online: device.lastEnvId ? online.has(device.lastEnvId) : false,
      })),
    );
  });

  /**
   * 新建设备并签发 token。
   *
   * 明文 token 只在这个响应里出现一次，之后无法再取——要换只能吊销重建。
   */
  app.post('/api/v1/exec/devices', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const parsed = createSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? '参数错误' }, 400);
    }

    const created = await getContainer()
      .get('execDeviceManager')
      .create(auth.userId, parsed.data.name);

    return c.json({ ...created, online: false }, 201);
  });

  /**
   * 吊销设备。
   *
   * 只写 `revoked_at`，不删行：保留审计痕迹，同时立刻让 token 失效。
   */
  app.delete('/api/v1/exec/devices/:id', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const id = c.req.param('id');
    if (!id) return c.json({ error: '缺少设备 id' }, 400);

    const revoked = await getContainer().get('execDeviceManager').revoke(auth.userId, id);
    if (!revoked) return c.json({ error: '设备不存在或已吊销' }, 404);

    return c.json({ ok: true });
  });

  /**
   * 当前可选的执行环境。
   *
   * 只返回该用户自己在线注册的机器；本机（master）不走这个接口，由前端固定项表达。
   */
  app.get('/api/v1/exec/environments', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const environments = getContainer().get('execHub').listOnline(auth.userId);

    return c.json(
      environments.map((env) => ({
        envId: env.envId,
        name: env.name,
        platform: env.platform,
        home: env.home,
        workspaceRoot: env.workspaceRoot,
        capabilities: env.capabilities,
        version: env.version,
      })),
    );
  });
}
