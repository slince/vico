import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { Variables } from '../index.js';
import { requireAdmin } from './helpers.js';
import { getContainer } from '../container.js';
import { AuthorizationError } from '../services/authorization/authorization-manager.js';

/** 角色新建 / 编辑请求体校验 */
const roleSchema = z.object({
  name: z.string().min(1, '角色名不能为空').max(50, '角色名最多 50 个字符'),
  description: z.string().max(200, '描述最多 200 个字符').optional(),
  permissions: z.array(z.string()).optional(),
});

/** 把授权服务业务错误映射成 HTTP 响应；其余异常冒泡到 onError */
function respondAuthzError(c: Context<{ Variables: Variables }>, err: unknown): Response | null {
  if (err instanceof AuthorizationError) return c.json({ error: err.message }, err.status);
  return null;
}

export function roleRoutes(app: Hono<{ Variables: Variables }>) {
  /** 角色列表（含绑定用户数），仅管理员 */
  app.get('/api/v1/roles', async (c) => {
    const auth = await requireAdmin(c);
    if (auth instanceof Response) return auth;
    const manager = getContainer().get('authorizationManager');
    return c.json(await manager.listRoles());
  });

  /** 新建自定义角色 */
  app.post('/api/v1/roles', async (c) => {
    const auth = await requireAdmin(c);
    if (auth instanceof Response) return auth;
    const body = await c.req.json();
    const parsed = roleSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? '参数错误' }, 400);
    }
    try {
      const manager = getContainer().get('authorizationManager');
      const created = await manager.createRole({
        name: parsed.data.name,
        description: parsed.data.description ?? '',
        permissions: parsed.data.permissions ?? [],
      });
      return c.json(created, 201);
    } catch (err) {
      const fallback = respondAuthzError(c, err);
      if (fallback) return fallback;
      throw err;
    }
  });

  /** 编辑角色 */
  app.patch('/api/v1/roles/:id', async (c) => {
    const auth = await requireAdmin(c);
    if (auth instanceof Response) return auth;
    const id = c.req.param('id');
    const body = await c.req.json();
    const parsed = roleSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? '参数错误' }, 400);
    }
    try {
      const manager = getContainer().get('authorizationManager');
      const updated = await manager.updateRole(id, {
        name: parsed.data.name,
        description: parsed.data.description ?? '',
        permissions: parsed.data.permissions ?? [],
      });
      if (!updated) return c.json({ error: '角色不存在' }, 404);
      return c.json(updated);
    } catch (err) {
      const fallback = respondAuthzError(c, err);
      if (fallback) return fallback;
      throw err;
    }
  });

  /** 删除角色；已绑定给成员时禁止删除（需先解绑） */
  app.delete('/api/v1/roles/:id', async (c) => {
    const auth = await requireAdmin(c);
    if (auth instanceof Response) return auth;
    const id = c.req.param('id');
    try {
      const manager = getContainer().get('authorizationManager');
      await manager.deleteRole(id);
      return c.json({ message: 'deleted' });
    } catch (err) {
      const fallback = respondAuthzError(c, err);
      if (fallback) return fallback;
      throw err;
    }
  });
}
