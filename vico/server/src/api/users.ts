import { Hono, type Context } from 'hono';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Variables } from '../index.js';
import { requireAdmin } from './helpers.js';
import { getContainer } from '../container.js';
import { user } from '../db/auth-schema.js';
import { AuthorizationError } from '../services/authorization/authorization-manager.js';

/** 新增成员请求体校验 */
export const createUserSchema = z.object({
  username: z.string().min(2, '用户名至少 2 个字符').max(50, '用户名最多 50 个字符'),
  name: z.string().min(1, '姓名不能为空').optional(),
  email: z.string().email('邮箱格式不正确'),
  password: z.string().min(8, '密码至少 8 位'),
});

/** 编辑成员请求体校验（用户名不可改；密码留空表示不重置） */
export const updateUserSchema = z.object({
  name: z.string().min(1, '姓名不能为空').optional(),
  email: z.string().email('邮箱格式不正确').optional(),
  password: z.string().min(8, '密码至少 8 位').optional(),
  roleIds: z.array(z.string()).optional(),
});

export type DeleteUserCheck =
  | { allowed: true }
  | { allowed: false; status: 403; error: string };

/**
 * 删除成员守卫（纯函数，便于单测）。
 * 规则：不能删除自己；不能删除最后一个 admin。
 */
export function checkDeleteUser(
  targetId: string,
  currentUserId: string,
  users: Array<{ id: string; role: string }>,
): DeleteUserCheck {
  if (targetId === currentUserId) {
    return { allowed: false, status: 403, error: '不能删除当前登录账号' };
  }
  const target = users.find((u) => u.id === targetId);
  if (!target) return { allowed: true };
  if (target.role === 'admin') {
    const adminCount = users.filter((u) => u.role === 'admin').length;
    if (adminCount <= 1) {
      return { allowed: false, status: 403, error: '不能删除最后一个管理员' };
    }
  }
  return { allowed: true };
}

/** 把授权服务抛出的业务错误映射成 HTTP 响应；其余异常冒泡到 onError */
function respondAuthzError(c: Context<{ Variables: Variables }>, err: unknown): Response | null {
  if (err instanceof AuthorizationError) return c.json({ error: err.message }, err.status);
  return null;
}

export function userRoutes(app: Hono<{ Variables: Variables }>) {
  /** 成员列表（附带绑定角色），仅管理员 */
  app.get('/api/v1/users', async (c) => {
    const auth = await requireAdmin(c);
    if (auth instanceof Response) return auth;
    const manager = getContainer().get('authorizationManager');
    return c.json(await manager.listUsersWithRoles());
  });

  /** 新增成员，默认普通用户、不绑定自定义角色 */
  app.post('/api/v1/users', async (c) => {
    const auth = await requireAdmin(c);
    if (auth instanceof Response) return auth;
    const body = await c.req.json();
    const parsed = createUserSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? '参数错误' }, 400);
    }
    try {
      const manager = getContainer().get('authorizationManager');
      const created = await manager.createUser(parsed.data);
      return c.json(created, 201);
    } catch (err) {
      const fallback = respondAuthzError(c, err);
      if (fallback) return fallback;
      throw err;
    }
  });

  /** 编辑成员：姓名 / 邮箱 / 重置密码 / 分配角色（用户名不可改），仅管理员 */
  app.patch('/api/v1/users/:id', async (c) => {
    const auth = await requireAdmin(c);
    if (auth instanceof Response) return auth;
    const id = c.req.param('id');
    const body = await c.req.json();
    const parsed = updateUserSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? '参数错误' }, 400);
    }
    try {
      const manager = getContainer().get('authorizationManager');
      const updated = await manager.updateUser(id, parsed.data);
      if (!updated) return c.json({ error: '用户不存在' }, 404);
      return c.json(updated);
    } catch (err) {
      const fallback = respondAuthzError(c, err);
      if (fallback) return fallback;
      throw err;
    }
  });

  /** 删除成员；FK 级联清 session/account/user_roles */
  app.delete('/api/v1/users/:id', async (c) => {
    const auth = await requireAdmin(c);
    if (auth instanceof Response) return auth;
    const id = c.req.param('id');
    const db = getContainer().get('db');
    const users = await db.select({ id: user.id, role: user.role }).from(user).all();
    const check = checkDeleteUser(id, auth.userId, users);
    if (!check.allowed) return c.json({ error: check.error }, check.status);
    await db.delete(user).where(eq(user.id, id)).run();
    return c.json({ message: 'deleted' });
  });
}
