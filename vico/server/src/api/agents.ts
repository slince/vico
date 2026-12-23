import {Hono} from 'hono';
import {and, eq} from 'drizzle-orm';
import {ZodError} from 'zod';
import type {Variables} from '../index.js';
import {getAuthContext} from './helpers.js';
import {getContainer} from '../container.js';
import {getAgent} from '../agent/get-agent.js';
import {schema} from '../db/db.js';

export function agentRoutes(app: Hono<{ Variables: Variables }>) {
  // ── 列表 ──
  app.get('/api/v1/agents', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;
    const agentManager = getContainer().get('agentManager');
    return c.json(await agentManager.list(auth));
  });

  // ── 创建 ──
  app.post('/api/v1/agents', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;
    const agentManager = getContainer().get('agentManager');
    try {
      const agent = await agentManager.create(await c.req.json(), auth);
      return c.json({ id: agent.id, message: 'created' });
    } catch (e: any) {
      if (e instanceof ZodError) {
        return c.json({ error: 'Invalid payload', issues: e.issues }, 400);
      }
      throw e;
    }
  });

  // ── 详情 ──
  app.get('/api/v1/agents/:id', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;
    const agentManager = getContainer().get('agentManager');
    const agent = await agentManager.getById(c.req.param('id'), auth);
    if (!agent) return c.json({ error: 'Agent not found' }, 404);
    return c.json(agent);
  });

  // ── 更新 ──
  app.patch('/api/v1/agents/:id', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;
    const agentManager = getContainer().get('agentManager');
    try {
      await agentManager.update(c.req.param('id'), await c.req.json(), auth);
    } catch (e: any) {
      if (e instanceof ZodError) return c.json({ error: 'Invalid payload', issues: e.issues }, 400);
      if (e.message === 'Agent not found') return c.json({ error: 'Agent not found' }, 404);
      if (e.message === 'Forbidden') return c.json({ error: 'Forbidden' }, 403);
      if (e.message === 'Cannot disable the default agent') return c.json({ error: e.message }, 403);
      throw e;
    }
    return c.json({ message: 'updated' });
  });

  // ── 删除 ──
  app.delete('/api/v1/agents/:id', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;
    const agentManager = getContainer().get('agentManager');
    try {
      await agentManager.remove(c.req.param('id'), auth);
    } catch (e: any) {
      if (e.message === 'Forbidden') return c.json({ error: 'Forbidden' }, 403);
      if (e.message === 'Cannot delete the default agent') {
        return c.json({ error: e.message }, 403);
      }
      throw e;
    }
    return c.json({ message: 'deleted' });
  });

  // ── 主对话 ──
  /**
   * 获取（必要时创建）当前用户在该 Agent 下的主对话。
   *
   * 绑定关系落在 agent_main_threads；若绑定的会话已被删除，则重建并覆盖，
   * 保证前端拿到的 threadId 永远可用。
   */
  app.get('/api/v1/agents/:id/main-thread', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const agentId = c.req.param('id');
    const agentManager = getContainer().get('agentManager');
    const detail = await agentManager.getById(agentId, auth);
    if (!detail) return c.json({ error: 'Agent not found' }, 404);

    const db = getContainer().get('db');
    const threadManager = getContainer().get('threadManager');
    const bindingTable = schema.agent_main_threads;

    const binding = await db.select().from(bindingTable)
      .where(and(
        eq(bindingTable.user_id, auth.userId),
        eq(bindingTable.agent_id, agentId),
      ))
      .get();

    if (binding) {
      const existing = await threadManager.getById(auth.userId, binding.thread_id);
      if (existing) return c.json({ threadId: binding.thread_id });
    }

    const agent = await getAgent(agentId);
    const thread = await agent.createThread({ userId: auth.userId });
    const now = Date.now();

    if (binding) {
      await db.update(bindingTable)
        .set({ thread_id: thread.id, updated_at: now })
        .where(and(
          eq(bindingTable.user_id, auth.userId),
          eq(bindingTable.agent_id, agentId),
        ))
        .run();
    } else {
      await db.insert(bindingTable).values({
        user_id: auth.userId,
        agent_id: agentId,
        thread_id: thread.id,
        created_at: now,
        updated_at: now,
      }).run();
    }

    return c.json({ threadId: thread.id });
  });

  // ── 语义记忆（用户 × Agent 一份，可在面板手改） ──
  app.get('/api/v1/agents/:id/memory', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const agentId = c.req.param('id');
    const agentManager = getContainer().get('agentManager');
    if (!(await agentManager.getById(agentId, auth))) return c.json({ error: 'Agent not found' }, 404);

    const agentMemory = getContainer().get('agentMemory');
    if (!agentMemory.isEnabled()) return c.json({ error: 'Semantic memory is disabled' }, 501);

    const snapshot = await agentMemory.read(auth.userId, agentId);
    return c.json(snapshot);
  });

  app.put('/api/v1/agents/:id/memory', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const agentId = c.req.param('id');
    const agentManager = getContainer().get('agentManager');
    if (!(await agentManager.getById(agentId, auth))) return c.json({ error: 'Agent not found' }, 404);

    const agentMemory = getContainer().get('agentMemory');
    if (!agentMemory.isEnabled()) return c.json({ error: 'Semantic memory is disabled' }, 501);

    const body = await c.req.json<{content?: unknown}>();
    if (typeof body.content !== 'string') return c.json({ error: 'content is required' }, 400);

    try {
      await agentMemory.write(auth.userId, agentId, body.content);
    } catch (e: any) {
      if (e?.message === 'Memory content is too long') return c.json({ error: e.message }, 413);
      throw e;
    }
    return c.json({ message: 'updated' });
  });

  // ── 首页自定义卡片 ──
  app.get('/api/v1/agents/:id/cards', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;
    const agentManager = getContainer().get('agentManager');
    if (!(await agentManager.getById(c.req.param('id'), auth))) {
      return c.json({ error: 'Agent not found' }, 404);
    }
    try {
      return c.json({ cards: await agentManager.getCards(c.req.param('id')) });
    } catch (e: any) {
      if (e?.message === 'Agent not found') return c.json({ error: 'Agent not found' }, 404);
      throw e;
    }
  });

  app.put('/api/v1/agents/:id/cards', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;
    const agentManager = getContainer().get('agentManager');
    try {
      const cards = await agentManager.replaceCards(c.req.param('id'), await c.req.json(), auth);
      return c.json({ cards, message: 'updated' });
    } catch (e: any) {
      if (e?.message === 'Agent not found') return c.json({ error: 'Agent not found' }, 404);
      if (e?.message === 'Forbidden') return c.json({ error: 'Forbidden' }, 403);
      if (e?.message === 'Card config is too large') return c.json({ error: e.message }, 413);
      if (e instanceof ZodError) {
        return c.json({ error: 'Invalid cards payload', issues: e.issues }, 400);
      }
      throw e;
    }
  });

  // ── 替换知识库 ──
  app.put('/api/v1/agents/:id/knowledge', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;
    const agentManager = getContainer().get('agentManager');
    try {
      await agentManager.replaceKnowledge(c.req.param('id'), await c.req.json(), auth);
    } catch (e: any) {
      if (e instanceof ZodError) return c.json({ error: 'Invalid payload', issues: e.issues }, 400);
      if (e?.message === 'Agent not found') return c.json({ error: 'Agent not found' }, 404);
      if (e?.message === 'Forbidden') return c.json({ error: 'Forbidden' }, 403);
      throw e;
    }
    return c.json({ message: 'updated' });
  });

  // ── Agent 可见的 MCP server 绑定 ──
  // 无绑定（空数组）= 默认全部可见，故 GET 额外返回 bound 标志，让 UI 区分
  // 「没配置过」与「明确只勾了这几个」。
  app.get('/api/v1/agents/:id/mcp-servers', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;
    const agentId = c.req.param('id');
    const mcpServers = getContainer().get('mcpServerManager');
    const rows = await mcpServers.list();
    const bound = await mcpServers.listForAgent(agentId);
    return c.json({
      bound: bound.length > 0,
      ids: bound,
      servers: rows.map((row) => ({ id: row.id, name: row.name, enabled: row.enabled })),
    });
  });

  app.put('/api/v1/agents/:id/mcp-servers', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;
    const agentId = c.req.param('id');
    const mcpServers = getContainer().get('mcpServerManager');
    try {
      const body = await c.req.json<{ ids?: unknown }>();
      if (!Array.isArray(body?.ids) || body.ids.some((id) => typeof id !== 'string')) {
        return c.json({ error: 'Invalid payload' }, 400);
      }
      const ids = body.ids as string[];
      // 先校验存在性：绑定到已删除的 server 只会让该 Agent 静默少掉工具，很难排查
      const existing = await mcpServers.existingIds(ids);
      if (existing.length !== new Set(ids).size) {
        return c.json({ error: 'Unknown MCP server' }, 400);
      }
      await mcpServers.setAgentServers(agentId, ids);
    } catch (e: any) {
      if (e instanceof ZodError) return c.json({ error: 'Invalid payload', issues: e.issues }, 400);
      throw e;
    }
    return c.json({ message: 'updated' });
  });
}
