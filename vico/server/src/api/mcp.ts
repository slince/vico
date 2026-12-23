// @vico/mcp-server - MCP server 配置与管理 API

import {Hono, type Context} from 'hono';
import {z} from 'zod';
import type {Variables} from '../index.js';
import {requireAdmin} from './helpers.js';
import {getContainer} from '../container.js';

/** 传输配置校验：两种传输字段集合不同，用判别联合 */
const transportSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('stdio'),
    command: z.string().min(1, 'command 不能为空'),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    cwd: z.string().optional(),
  }),
  z.object({
    type: z.literal('http'),
    url: z.string().url('url 格式不正确'),
    headers: z.record(z.string(), z.string()).optional(),
  }),
]);

/** 新建 / 编辑请求体 */
const serverSchema = z.object({
  name: z
    .string()
    .min(1, '名称不能为空')
    .max(50, '名称最多 50 个字符')
    // 名字会进工具名（mcp__{name}__{tool}），限制成模型友好的字符集
    .regex(/^[a-zA-Z0-9_-]+$/, '名称只能包含字母、数字、下划线和短横线'),
  enabled: z.boolean().optional(),
  transport: transportSchema,
});

/** 编辑请求体：字段全部可选，但至少要有一个 */
const patchSchema = serverSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  {message: '没有要更新的字段'},
);

/** 业务错误 → HTTP：重名 409，其余 500 冒泡 */
function respondManagerError(c: Context<{ Variables: Variables }>, err: unknown): Response | null {
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes('名称已存在')) return c.json({error: message}, 409);
  if (message.includes('不存在')) return c.json({error: message}, 404);
  return c.json({error: message}, 400);
}

export function mcpRoutes(app: Hono<{ Variables: Variables }>) {
  /**
   * server 列表 + 连接状态。
   *
   * 配置来自 DB、状态来自连接池内存快照，两者按 name 合并：
   * 状态缺失（未启用或刚保存还没连上）时给 `idle`。
   */
  app.get('/api/v1/mcp/servers', async (c) => {
    const auth = await requireAdmin(c);
    if (auth instanceof Response) return auth;

    const manager = getContainer().get('mcpServerManager');
    const pool = getContainer().get('mcp');
    const servers = await manager.list();
    const statusByName = new Map((pool?.status() ?? []).map((s) => [s.name, s]));

    return c.json(
      servers.map((server) => ({
        ...server,
        status: statusByName.get(server.name) ?? {
          name: server.name,
          state: 'idle',
          transport: server.transport.type,
          toolCount: 0,
        },
        tools: (pool?.snapshot([server.name])[0]?.tools ?? []).map((tool) => ({
          name: tool.name,
          description: tool.description ?? null,
        })),
      })),
    );
  });

  /** 新建 */
  app.post('/api/v1/mcp/servers', async (c) => {
    const auth = await requireAdmin(c);
    if (auth instanceof Response) return auth;

    const parsed = serverSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({error: parsed.error.issues[0]?.message ?? '参数错误'}, 400);
    }

    try {
      const created = await getContainer().get('mcpServerManager').create(parsed.data, null);
      return c.json(created, 201);
    } catch (err) {
      return respondManagerError(c, err) ?? c.json({error: String(err)}, 500);
    }
  });

  /** 试连一个未保存的配置（表单「测试连接」按钮） */
  app.post('/api/v1/mcp/servers/test', async (c) => {
    const auth = await requireAdmin(c);
    if (auth instanceof Response) return auth;

    const parsed = serverSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({error: parsed.error.issues[0]?.message ?? '参数错误'}, 400);
    }
    return c.json(await getContainer().get('mcpServerManager').test(parsed.data));
  });

  /** 编辑。改 name / transport 会触发对应 server 重连 */
  app.patch('/api/v1/mcp/servers/:id', async (c) => {
    const auth = await requireAdmin(c);
    if (auth instanceof Response) return auth;

    const parsed = patchSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({error: parsed.error.issues[0]?.message ?? '参数错误'}, 400);
    }

    try {
      return c.json(await getContainer().get('mcpServerManager').update(c.req.param('id'), parsed.data));
    } catch (err) {
      return respondManagerError(c, err) ?? c.json({error: String(err)}, 500);
    }
  });

  /** 删除。断开该 server 的连接并释放子进程 */
  app.delete('/api/v1/mcp/servers/:id', async (c) => {
    const auth = await requireAdmin(c);
    if (auth instanceof Response) return auth;

    try {
      await getContainer().get('mcpServerManager').delete(c.req.param('id'));
      return c.json({ok: true});
    } catch (err) {
      return respondManagerError(c, err) ?? c.json({error: String(err)}, 500);
    }
  });

  /** 已配 server 的实时状态（健康检查 / 轻量轮询） */
  app.get('/api/v1/mcp/status', async (c) => {
    const auth = await requireAdmin(c);
    if (auth instanceof Response) return auth;

    const pool = getContainer().get('mcp');
    return c.json({enabled: pool !== undefined, servers: pool?.status() ?? []});
  });
}
