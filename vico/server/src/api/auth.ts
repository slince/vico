import { Hono } from 'hono';
import type { Variables } from '../index.js';
import { getContainer } from '../container.js';

/**
 * 受保护的认证路由（在 JWT 中间件之后注册）。
 * better-auth 的 /api/auth/* 端点由 auth.handler() 直接处理。
 */
export function authRoutes(app: Hono<{ Variables: Variables }>) {
  /** 获取当前登录用户信息 + 可见菜单权限（内置 admin 全量，普通用户取角色并集） */
  app.get('/api/v1/auth/me', async (c) => {
    const user = c.get('user');
    const session = c.get('session');
    if (!user) return c.json({ error: 'Not authenticated' }, 401);
    const role = (user as { role?: string }).role ?? 'user';
    const manager = getContainer().get('authorizationManager');
    const permissions = await manager.getUserPermissions(user.id, role);
    return c.json({
      id: user.id,
      // better-auth username 插件类型推断在 zod v4 下不完整，运行时确保 username 字段存在
      username: (user as { username?: string }).username ?? user.name,
      role,
      permissions,
    });
  });
}
