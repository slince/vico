import { Hono } from 'hono';
import type { Variables } from '../index.js';
import {ManualCompactionError, TargetPressureConfigError} from '@vico/compaction';
import { getAuthContext } from './helpers.js';
import { getContainer } from '../container.js';
import { getAgent } from '../agent/get-agent.js';

export function threadRoutes(app: Hono<{ Variables: Variables }>) {
  /** POST /api/v1/threads — 创建会话（新会话提交消息前调用，提前拿到真实 thread id） */
  app.post('/api/v1/threads', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const body = await c.req.json();
    const agentId = body.agentId as string;
    if (!agentId) {
      return c.json({ error: 'agentId is required' }, 400);
    }

    const workspace = typeof body.workspace === 'string' ? (body.workspace as string) : undefined;

    const agent = await getAgent(agentId);
    const thread = await agent.createThread({ userId: auth.userId, workspace });
    return c.json(thread, 201);
  });

  /**
   * GET /api/v1/threads — 线程列表
   *
   * 支持 `search` / `agent_id` 筛选与 `limit` / `offset` 分页。
   * `limit` 省略时返回全部（其它页面的会话选择器依赖全量，保持兼容）；
   * 会话列表页必须传 `limit`，否则会随会话数线性变慢。
   */
  app.get('/api/v1/threads', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const rawLimit = c.req.query('limit');
    const rawOffset = c.req.query('offset');
    const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
    const offset = rawOffset ? Number.parseInt(rawOffset, 10) : undefined;
    if (rawLimit !== undefined && (!Number.isFinite(limit) || (limit ?? 0) <= 0)) {
      return c.json({ error: 'limit must be a positive integer' }, 400);
    }
    if (rawOffset !== undefined && (!Number.isFinite(offset) || (offset ?? 0) < 0)) {
      return c.json({ error: 'offset must be a non-negative integer' }, 400);
    }

    const threadManager = getContainer().get('threadManager');
    const filters = {
      search: c.req.query('search')?.toLowerCase(),
      agent_id: c.req.query('agent_id'),
      limit,
      offset,
    };
    return c.json(await threadManager.list(auth.userId, filters));
  });

  /**
   * GET /api/v1/threads/:id — 线程详情（含消息，支持分页）
   *
   * 两种分页方式：
   * - `?turns=20&beforeTurnId=<id>`：按 turn 倒序分页（UI 历史翻页用），
   *   响应带 `hasMore` / `nextCursor`；
   * - `?limit=50&start=0`：按消息条数正序切片（旧行为）。
   */
  app.get('/api/v1/threads/:id', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;
    const threadManager = getContainer().get('threadManager');
    const rawLimit = c.req.query('limit');
    const rawStart = c.req.query('start');
    const rawTurns = c.req.query('turns');
    const beforeTurnId = c.req.query('beforeTurnId');
    const limit = rawLimit ? parseInt(rawLimit, 10) : undefined;
    const start = rawStart ? parseInt(rawStart, 10) : undefined;
    const turns = rawTurns ? parseInt(rawTurns, 10) : undefined;
    if (rawTurns !== undefined && (!Number.isFinite(turns) || (turns ?? 0) <= 0)) {
      return c.json({ error: 'turns must be a positive integer' }, 400);
    }
    const thread = await threadManager.getById(auth.userId, c.req.param('id'), {
      limit,
      start,
      ...(turns !== undefined && { turns }),
      ...(beforeTurnId !== undefined && { beforeTurnId }),
    });
    if (!thread) return c.json({ error: 'Thread not found' }, 404);
    return c.json(thread);
  });

  /** DELETE /api/v1/threads/:id — 删除线程 */
  app.delete('/api/v1/threads/:id', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;
    const threadManager = getContainer().get('threadManager');
    const deleted = await threadManager.delete(auth.userId, c.req.param('id'));
    if (!deleted) return c.json({ error: 'Thread not found' }, 404);
    return c.json({ success: true });
  });

  /** PATCH /api/v1/threads/:id — 重命名 / 归档 / 取消归档 */
  app.patch('/api/v1/threads/:id', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const body = await c.req.json();
    const threadManager = getContainer().get('threadManager');
    const title = typeof body.title === 'string' ? (body.title as string) : undefined;
    const archived = typeof body.archived === 'boolean' ? (body.archived as boolean) : undefined;
    if (title === undefined && archived === undefined) {
      return c.json({ error: 'title or archived is required' }, 400);
    }

    const ok = await threadManager.update(auth.userId, c.req.param('id'), { title, archived });
    if (!ok) return c.json({ error: 'Thread not found' }, 404);
    return c.json({ success: true });
  });

  /** POST /api/v1/threads/:id/compact — 主动压缩会话历史 */
  app.post('/api/v1/threads/:id/compact', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const threadId = c.req.param('id');
    const threadManager = getContainer().get('threadManager');
    const thread = await threadManager.getById(auth.userId, threadId);
    if (!thread) return c.json({ error: 'Thread not found' }, 404);

    const agent = await getAgent(thread.agentId);
    if (!agent.compactor) return c.json({ error: 'Compaction not configured for this agent' }, 501);

    try {
      const result = await agent.compactThread(threadId, c.req.raw.signal);
      if (!result) return c.json({ compacted: false });
      return c.json(result);
    } catch (err) {
      // contextWindow 未配置时主动压缩抛配置错误，映射为 400 而非 500（spec §10）
      if (err instanceof TargetPressureConfigError) {
        return c.json({ error: err.message }, 400);
      }
      if (err instanceof ManualCompactionError) {
        const code = (err as ManualCompactionError).code;
        if (code === 'busy') return c.json({ error: 'Compaction already in progress' }, 409);
        return c.json({ error: err.message }, 400);
      }
      throw err;
    }
  });
}
