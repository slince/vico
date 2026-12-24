import type {RecentThread, ThreadDetail, ThreadItem} from './types.js';
import {type ThreadStore, type TurnCursor, toModelMessages} from '@vico/thread';
import type {AgentManager} from '../agent/agent-manager.js';

/** 前台展示的消息角色 */
const VISIBLE_ROLES = ['user', 'assistant', 'system', 'tool'];

/**
 * 批量统计消息数时每批的线程数。
 *
 * SQLite 默认单条语句最多 999 个绑定参数，一次把几千个 threadId 塞进 inArray 会直接报错，
 * 所以按批切分；这个量级下每批仍只有一条聚合查询。
 */
const COUNT_BATCH_SIZE = 200;

export class ThreadManager {
  constructor(
    private readonly store: ThreadStore,
    private readonly agentManager: AgentManager,
  ) {}

  /**
   * 会话列表。
   *
   * 分页策略：
   * - 无 `search`：`limit`/`offset` 直接下推到 SQL，只取当前页；
   * - 有 `search`：标题搜索目前只能在内存里做，所以先取该用户的全部会话再过滤、再切片，
   *   但消息数依然是**一次批量聚合**而不是逐条数，代价被压到两条查询。
   *
   * 消息数走 `countEntriesByThread` 一条 group by 查询，避免原先每条会话一次 getEntries 的 N+1。
   */
  async list(
    userId: string,
    filters?: { search?: string; agent_id?: string; limit?: number; offset?: number },
  ): Promise<ThreadItem[]> {
    const search = filters?.search?.toLowerCase();
    const agentIdFilter = filters?.agent_id || undefined;
    const limit = filters?.limit;
    const offset = filters?.offset;

    if (search) {
      // 搜索是内存过滤，必须先把候选集会齐；分页挪到过滤之后
      const all = await this.store.listThreads({ userId, agentId: agentIdFilter });
      const matched = all
        .filter((thread) => thread.title?.toLowerCase().includes(search))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      const page = matched.slice(offset ?? 0, limit != null ? (offset ?? 0) + limit : undefined);
      return this._withMessageCounts(page);
    }

    const page = await this.store.listThreads({ userId, agentId: agentIdFilter, limit, offset });
    return this._withMessageCounts(page);
  }

  /** 给一页会话补上消息数（一次批量聚合，失败时退化为 0 而不是整个列表报错） */
  private async _withMessageCounts(
    threads: Awaited<ReturnType<ThreadStore['listThreads']>>,
  ): Promise<ThreadItem[]> {
    if (threads.length === 0) return [];

    const counts: Record<string, number> = {};
    try {
      for (let i = 0; i < threads.length; i += COUNT_BATCH_SIZE) {
        const batch = threads.slice(i, i + COUNT_BATCH_SIZE).map((thread) => thread.id);
        Object.assign(counts, await this.store.countEntriesByThread(batch, { roles: VISIBLE_ROLES }));
      }
    } catch { /* 消息计数失败不影响列表返回 */ }

    return threads.map((thread) => ({ ...thread, messageCount: counts[thread.id] ?? 0 }));
  }

  /** 会话总数（dashboard 用，一条 COUNT 查询，不再全量拉取后取 length） */
  async count(userId: string): Promise<number> {
    return this.store.countThreads({ userId });
  }


  /**
   * 线程详情（含消息）。
   *
   * 两种取法：
   * - **turn 分页**（`turns`）：历史倒序分页，取最近 N 个 turn 的消息，翻页用 `beforeTurnId` 游标；
   *   以 turn 为分页单位，保证同一 turn 的消息不会被切到两页（渲染侧按 turn 合并）。
   * - **消息分页**（`limit`/`start`）：旧行为，按消息条数正序切片。
   */
  async getById(
    userId: string,
    id: string,
    pagination?: {
      limit?: number;
      start?: number;
      /** 按 turn 分页：本页最多包含多少个 turn */
      turns?: number;
      /** turn 分页游标：只返回该 turn 之前的轮次 */
      beforeTurnId?: string;
    },
  ): Promise<ThreadDetail | null> {
    const thread = await this.store.getThread(id);
    if (!thread) return null;

    if (thread.userId && thread.userId !== userId) return null;

    // 消息总数（UI 展示用）：一次聚合查询，与分页方式无关
    let messageCount: number;

    if (pagination?.turns != null) {
      const pageSize = pagination.turns;
      // 多取一条用于判断是否还有更早的轮次
      let cursor: TurnCursor | undefined;
      if (pagination.beforeTurnId) {
        const anchor = await this.store.getTurn(pagination.beforeTurnId);
        // 游标指向的 turn 不存在（或属于别的线程）时不返回数据，避免游标失配导致重复页
        if (!anchor || anchor.threadId !== id) {
          const all = await this.store.getEntries(id, {roles: VISIBLE_ROLES});
          return {...thread, messageCount: all.length, messages: [], hasMore: false};
        }
        cursor = {createdAt: anchor.createdAt, id: anchor.id};
      }

      const recentTurns = await this.store.getRecentTurns(id, pageSize + 1, {before: cursor});
      const hasMore = recentTurns.length > pageSize;
      const pageTurns = recentTurns.slice(0, pageSize);
      // getEntriesByTurns 内部按 created_at 升序返回
      const entries = await this.store.getEntriesByTurns(pageTurns.map((t) => t.id));
      const all = await this.store.getEntries(id, {roles: VISIBLE_ROLES});
      messageCount = all.length;

      const oldest = pageTurns[pageTurns.length - 1];
      return {
        ...thread,
        messageCount,
        messages: toModelMessages(entries),
        hasMore,
        // 还有更早的轮次时，把本页最老的那个 turn 作为下一页游标
        nextCursor: hasMore && oldest ? oldest.id : undefined,
      };
    }

    const entries = await this.store.getEntries(id, {...pagination, roles: VISIBLE_ROLES});
    if (pagination?.limit != null) {
      const all = await this.store.getEntries(id, {roles: VISIBLE_ROLES});
      messageCount = all.length;
    } else {
      messageCount = entries.length;
    }

    const messages = toModelMessages(entries);
    return { ...thread, messageCount, messages};
  }

  async recent(userId: string, limit = 5): Promise<RecentThread[]> {
    // limit 下推：只取最近 N 条，不再全量拉取后 slice
    const threads = await this.store.listThreads({ userId, limit });

    const items: RecentThread[] = [];
    for (const thread of threads) {
      const agentName = thread.agentId
        ? await this.agentManager.getName(thread.agentId)
        : undefined;

      let lastMessage: string | undefined;
      let messageCount = 0;
      try {
        const entries = await this.store.getEntries(thread.id, { roles: VISIBLE_ROLES });
        messageCount = entries.length;
        if (entries.length > 0) {
          const last = entries[entries.length - 1];
          const lastContent = last.content;
          if (typeof lastContent === 'string') {
            lastMessage = lastContent || undefined;
          } else if (Array.isArray(lastContent)) {
            // 从原生 parts 中提取纯文本用于预览
            lastMessage = (lastContent as Array<{ type: string; text?: string }>)
              .filter((p) => p.type === 'text' || p.type === 'reasoning')
              .map((p) => p.text ?? '')
              .join(' ') || undefined;
          }
        }
      } catch {}

      items.push({
        id: thread.id,
        title: thread.title || '',
        agentName,
        messageCount,
        lastMessage,
        updatedAt: thread.updatedAt || Date.now(),
      });
    }

    return items;
  }

  async delete(userId: string, id: string): Promise<boolean> {
    const thread = await this.store.getThread(id);
    if (!thread) return false;
    if (thread.userId && thread.userId !== userId) return false;

    try {
      await this.store.deleteThread(id);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 更新会话（重命名 / 归档 / 取消归档），校验归属后透传给 ThreadStore。
   *
   * @returns 更新成功返回 true；会话不存在或不属于当前用户返回 false
   */
  async update(
    userId: string,
    id: string,
    patch: { title?: string; archived?: boolean },
  ): Promise<boolean> {
    const thread = await this.store.getThread(id);
    if (!thread) return false;
    if (thread.userId && thread.userId !== userId) return false;

    try {
      await this.store.updateThread(id, patch);
      return true;
    } catch {
      return false;
    }
  }
}
