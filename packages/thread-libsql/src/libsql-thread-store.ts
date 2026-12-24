// @vico/thread-libsql — Drizzle-backed ThreadStore implementation
import { eq, desc, inArray, notInArray, and, or, lt, count } from 'drizzle-orm';
import type { LibSQLDatabase } from 'drizzle-orm/libsql';
import { deserializeContent, serializeContent, type ThreadStore, type Thread, type Turn, type TurnCursor, type Message } from '@vico/thread';
import {
  threads,
  turns,
  messages,
} from './schema.js';
import type * as schema from './schema.js';

/** LibSqlThreadStore 构造选项 */
export interface LibSqlThreadStoreOptions {
  /** Drizzle LibSQL 数据库实例（schema 需包含本包的表） */
  db: LibSQLDatabase<typeof schema>;
}

/** LibSQL 版 ThreadStore。 */
export class LibSqlThreadStore implements ThreadStore {
  private db: LibSQLDatabase<typeof schema>;

  constructor(options: LibSqlThreadStoreOptions) {
    this.db = options.db;
  }

  // --- Thread ---

  async createThread(agentId: string, title: string, id: string, opts?: { userId?: string; metadata?: Record<string, unknown> }): Promise<Thread> {
    const threadId = id || crypto.randomUUID();
    const now = Date.now();
    await this.db.insert(threads).values({
      id: threadId,
      agent_id: agentId,
      user_id: opts?.userId ?? null,
      title: title ?? null,
      metadata: opts?.metadata ? JSON.stringify(opts.metadata) : null,
      archived: false,
      created_at: now,
      updated_at: now,
    });
    return { id: threadId, agentId, userId: opts?.userId, title: title || undefined, metadata: opts?.metadata, archived: false, createdAt: now, updatedAt: now };
  }

  async getThread(threadId: string): Promise<Thread | undefined> {
    const rows = await this.db
      .select()
      .from(threads)
      .where(eq(threads.id, threadId))
      .limit(1);
    return rows.length === 0 ? undefined : this._toThread(rows[0]);
  }

  async listThreads(filter?: {
    agentId?: string;
    userId?: string;
    limit?: number;
    offset?: number;
  }): Promise<Thread[]> {
    // 条件必须一次性 and 起来：Drizzle 的 where 是覆盖语义，
    // 连续两次 .where() 会让后一个条件顶掉前一个（曾导致 agent_id 过滤失效、列出全部会话）。
    const conditions = [];
    if (filter?.agentId) conditions.push(eq(threads.agent_id, filter.agentId));
    if (filter?.userId) conditions.push(eq(threads.user_id, filter.userId));

    const base = this.db
      .select()
      .from(threads)
      .orderBy(desc(threads.updated_at));
    const filtered = conditions.length > 0
      ? base.where(conditions.length === 1 ? conditions[0] : and(...conditions))
      : base;
    // limit/offset 下推到 SQL：列表页只取当前页，避免把全部会话拉进内存
    const paged = filter?.offset ? filtered.offset(filter.offset) : filtered;
    const rows = await (filter?.limit ? paged.limit(filter.limit) : paged);
    return rows.map((r) => this._toThread(r));
  }

  async countThreads(filter?: { agentId?: string; userId?: string }): Promise<number> {
    const conditions = [];
    if (filter?.agentId) conditions.push(eq(threads.agent_id, filter.agentId));
    if (filter?.userId) conditions.push(eq(threads.user_id, filter.userId));

    const base = this.db.select({ total: count() }).from(threads);
    const rows = conditions.length > 0
      ? await base.where(conditions.length === 1 ? conditions[0] : and(...conditions))
      : await base;
    return Number(rows[0]?.total ?? 0);
  }

  async updateThread(threadId: string, patch: Partial<Pick<Thread, 'title' | 'metadata' | 'archived'>>): Promise<void> {
    const values: Record<string, unknown> = { updated_at: Date.now() };
    if (patch.title !== undefined) values.title = patch.title;
    if (patch.metadata !== undefined) values.metadata = JSON.stringify(patch.metadata);
    if (patch.archived !== undefined) values.archived = patch.archived;
    if (Object.keys(values).length === 1) return; // only updated_at
    await this.db.update(threads).set(values).where(eq(threads.id, threadId));
  }

  async deleteThread(threadId: string): Promise<void> {
    // 先删子表（messages/turns），再删主表 threads，避免外键约束冲突
    await this.db.delete(messages).where(eq(messages.thread_id, threadId));
    await this.db.delete(turns).where(eq(turns.thread_id, threadId));
    await this.db.delete(threads).where(eq(threads.id, threadId));
  }

  // --- Turn ---

  async createTurn(threadId: string, opts?: { forkedFrom?: Turn['forkedFrom'] }): Promise<Turn> {
    const id = crypto.randomUUID();
    const now = Date.now();
    await this.db.insert(turns).values({
      id,
      thread_id: threadId,
      status: 'running',
      steps: 0,
      forked_from: opts?.forkedFrom ? JSON.stringify(opts.forkedFrom) : null,
      created_at: now,
    });
    return { id, threadId, status: 'running', steps: 0, forkedFrom: opts?.forkedFrom ?? null, createdAt: now };
  }

  async updateTurn(turnId: string, patch: Partial<Turn>): Promise<void> {
    const values: Record<string, unknown> = {};
    if (patch.status !== undefined) values.status = patch.status;
    if (patch.steps !== undefined) values.steps = patch.steps;
    if (patch.metadata !== undefined) values.metadata = JSON.stringify(patch.metadata);
    if (patch.forkedFrom !== undefined) values.forked_from = patch.forkedFrom ? JSON.stringify(patch.forkedFrom) : null;
    if (Object.keys(values).length === 0) return;
    await this.db
      .update(turns)
      .set(values)
      .where(eq(turns.id, turnId));
  }

  async getTurn(turnId: string): Promise<Turn | undefined> {
    const rows = await this.db
      .select()
      .from(turns)
      .where(eq(turns.id, turnId))
      .limit(1);
    return rows.length === 0 ? undefined : this._toTurn(rows[0]);
  }

  async getTurns(turnIds: string[]): Promise<Turn[]> {
    if (turnIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(turns)
      .where(inArray(turns.id, turnIds));
    return rows.map((r) => this._toTurn(r));
  }

  // --- Message ---

  async appendEntries(
    entries: Omit<Message, 'createdAt'>[],
  ): Promise<Message[]> {
    const now = Date.now();
    const results: Message[] = [];
    const rows: (typeof messages.$inferInsert)[] = [];
    for (const entry of entries) {
      // id 由调用方（引擎）指定，落库沿用保证流式与历史是同一标识
      const { id } = entry;
      results.push({ ...entry, createdAt: now });
      rows.push({
        id,
        thread_id: entry.threadId,
        turn_id: entry.turnId,
        role: entry.role,
        content: serializeContent(entry.content),
        metadata: entry.metadata ? JSON.stringify(entry.metadata) : null,
        created_at: now,
      });
    }
    if (rows.length > 0) {
      await this.db.insert(messages).values(rows);
    }
    return results;
  }

  async getEntries(
    threadId: string,
    options?: { limit?: number; start?: number; roles?: string[]; includeArchived?: boolean },
  ): Promise<Message[]> {
    const start = options?.start ?? 0;
    const conditions = [eq(messages.thread_id, threadId)];
    if (options?.roles?.length) {
      conditions.push(inArray(messages.role, options.roles));
    }
    if (options?.includeArchived === false) {
      conditions.push(eq(messages.archived, false));
    }
    const base = this.db
      .select()
      .from(messages)
      .where(and(...conditions))
      .orderBy(messages.created_at)
      .offset(start);
    const rows = await (options?.limit ? base.limit(options.limit) : base);
    return rows.map((r) => this._toMessage(r));
  }

  async countEntriesByThread(
    threadIds: string[],
    options?: { roles?: string[]; includeArchived?: boolean },
  ): Promise<Record<string, number>> {
    if (threadIds.length === 0) return {};
    const conditions = [inArray(messages.thread_id, threadIds)];
    if (options?.roles?.length) {
      conditions.push(inArray(messages.role, options.roles));
    }
    if (options?.includeArchived === false) {
      conditions.push(eq(messages.archived, false));
    }
    // 一条 group by 出全部线程的消息数，替代逐个线程 getEntries().length
    const rows = await this.db
      .select({ threadId: messages.thread_id, total: count() })
      .from(messages)
      .where(and(...conditions))
      .groupBy(messages.thread_id);

    const result: Record<string, number> = {};
    for (const row of rows) {
      result[row.threadId] = Number(row.total);
    }
    return result;
  }

  async getEntriesByTurns(turnIds: string[], options?: { includeArchived?: boolean }): Promise<Message[]> {
    if (turnIds.length === 0) return [];
    const conditions = [inArray(messages.turn_id, turnIds)];
    if (options?.includeArchived === false) {
      conditions.push(eq(messages.archived, false));
    }
    const rows = await this.db
      .select()
      .from(messages)
      .where(and(...conditions))
      .orderBy(messages.created_at);
    return rows.map((r) => this._toMessage(r));
  }

  async archiveMessagesByTurns(
    threadId: string,
    turnIds: string[],
    options?: { excludeEntryIds?: string[] },
  ): Promise<void> {
    if (turnIds.length === 0) return;
    const conditions = [eq(messages.thread_id, threadId), inArray(messages.turn_id, turnIds)];
    const excluded = options?.excludeEntryIds ?? [];
    if (excluded.length > 0) conditions.push(notInArray(messages.id, excluded));
    await this.db
      .update(messages)
      .set({ archived: true })
      .where(and(...conditions));
  }

  async getRecentTurns(
    threadId: string,
    limit: number,
    options?: {status?: Turn['status']; before?: TurnCursor},
  ): Promise<Turn[]> {
    const conditions = [eq(turns.thread_id, threadId)];
    if (options?.status) {
      conditions.push(eq(turns.status, options.status));
    }
    // 游标只取更早的轮次：created_at < cursor，或同毫秒时 id 更小
    if (options?.before) {
      const {createdAt, id} = options.before;
      conditions.push(
        or(
          lt(turns.created_at, createdAt),
          and(eq(turns.created_at, createdAt), lt(turns.id, id)),
        )!,
      );
    }
    const rows = await this.db
      .select()
      .from(turns)
      .where(and(...conditions))
      .orderBy(desc(turns.created_at), desc(turns.id))
      .limit(limit);
    return rows.map((r) => this._toTurn(r));
  }

  async getLatestTurn(threadId: string): Promise<Turn | undefined> {
    const rows = await this.db
      .select()
      .from(turns)
      .where(eq(turns.thread_id, threadId))
      .orderBy(desc(turns.created_at))
      .limit(1);
    return rows.length === 0 ? undefined : this._toTurn(rows[0]);
  }

  // --- Private mappers ---

  private _toThread(r: typeof threads.$inferSelect): Thread {
    return {
      id: r.id,
      agentId: r.agent_id,
      userId: r.user_id ?? undefined,
      title: r.title ?? undefined,
      metadata: r.metadata ? (JSON.parse(r.metadata) as Record<string, unknown>) : undefined,
      archived: r.archived,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private _toTurn(r: typeof turns.$inferSelect): Turn {
    return {
      id: r.id,
      threadId: r.thread_id,
      status: r.status as Turn['status'],
      steps: r.steps,
      metadata: r.metadata ? (JSON.parse(r.metadata) as Record<string, unknown>) : undefined,
      forkedFrom: r.forked_from ? (JSON.parse(r.forked_from) as { turnId: string; version: number }) : null,
      createdAt: r.created_at,
    };
  }

  private _toMessage(r: typeof messages.$inferSelect): Message {
    return {
      id: r.id,
      threadId: r.thread_id,
      turnId: r.turn_id,
      role: r.role,
      content: deserializeContent(r.content),
      metadata: r.metadata ? (JSON.parse(r.metadata) as Record<string, unknown>) : undefined,
      archived: r.archived,
      createdAt: r.created_at,
    };
  }
}
