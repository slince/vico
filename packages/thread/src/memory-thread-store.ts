/** src/thread/memory-thread-store.ts */
import type { ThreadStore, Thread, Turn, TurnCursor, Message, ThreadContext } from './thread-store.js';
/** 内存版 ThreadStore — 所有数据存于 Map，进程重启后丢失 */
export class InMemoryThreadStore implements ThreadStore {
  private threads: Map<string, Thread> = new Map();
  private turns: Map<string, Turn> = new Map();
  private messages: Map<string, Message[]> = new Map();

  // Thread 操作

  async createThread(agentId: string, title: string, id: string, opts?: ThreadContext): Promise<Thread> {
    const now = Date.now();
    const thread: Thread = {
      id,
      agentId,
      userId: opts?.userId,
      title,
      metadata: opts?.metadata,
      archived: false,
      createdAt: now,
      updatedAt: now,
    };
    this.threads.set(thread.id, thread);
    return thread;
  }

  async getThread(threadId: string): Promise<Thread | undefined> {
    return this.threads.get(threadId);
  }

  async listThreads(filter?: {
    agentId?: string;
    userId?: string;
    limit?: number;
    offset?: number;
  }): Promise<Thread[]> {
    const matched = this._matchThreads(filter);
    // 与 DB 实现对齐：按 updatedAt 倒序，再切片
    matched.sort((a, b) => b.updatedAt - a.updatedAt);
    const start = filter?.offset ?? 0;
    const end = filter?.limit != null ? start + filter.limit : undefined;
    return matched.slice(start, end);
  }

  async countThreads(filter?: { agentId?: string; userId?: string }): Promise<number> {
    return this._matchThreads(filter).length;
  }

  private _matchThreads(filter?: { agentId?: string; userId?: string }): Thread[] {
    return [...this.threads.values()].filter((t) => {
      if (filter?.agentId && t.agentId !== filter.agentId) return false;
      if (filter?.userId && t.userId !== filter.userId) return false;
      return true;
    });
  }

  async updateThread(threadId: string, patch: Partial<Pick<Thread, 'title' | 'metadata' | 'archived'>>): Promise<void> {
    const t = this.threads.get(threadId);
    if (!t) return;
    if (patch.title !== undefined) t.title = patch.title;
    if (patch.metadata !== undefined) t.metadata = patch.metadata;
    if (patch.archived !== undefined) t.archived = patch.archived;
    t.updatedAt = Date.now();
  }

  async deleteThread(threadId: string): Promise<void> {
    this.threads.delete(threadId);
    this.messages.delete(threadId);
    for (const [turnId, turn] of this.turns) {
      if (turn.threadId === threadId) this.turns.delete(turnId);
    }
  }

  // Turn 操作

  async createTurn(threadId: string, opts?: { forkedFrom?: Turn['forkedFrom'] }): Promise<Turn> {
    const turn: Turn = {
      id: crypto.randomUUID(),
      threadId,
      status: 'running',
      steps: 0,
      forkedFrom: opts?.forkedFrom ?? null,
      createdAt: Date.now(),
    };
    this.turns.set(turn.id, turn);
    return turn;
  }

  async updateTurn(turnId: string, patch: Partial<Turn>): Promise<void> {
    const turn = this.turns.get(turnId);
    if (turn) Object.assign(turn, patch);
  }

  async getTurn(turnId: string): Promise<Turn | undefined> {
    return this.turns.get(turnId);
  }

  async getTurns(turnIds: string[]): Promise<Turn[]> {
    if (turnIds.length === 0) return [];
    const ids = new Set(turnIds);
    const result: Turn[] = [];
    for (const turn of this.turns.values()) {
      if (ids.has(turn.id)) result.push(turn);
    }
    return result;
  }

  // Message 操作

  async appendEntries(entries: Omit<Message, 'createdAt'>[]): Promise<Message[]> {
    return entries.map(entry => {
      const msg: Message = {
        ...entry,
        createdAt: Date.now(),
      };
      const list = this.messages.get(entry.threadId) ?? [];
      list.push(msg);
      this.messages.set(entry.threadId, list);
      return msg;
    });
  }

  async countEntriesByThread(
    threadIds: string[],
    options?: { roles?: string[]; includeArchived?: boolean },
  ): Promise<Record<string, number>> {
    const result: Record<string, number> = {};
    if (threadIds.length === 0) return result;
    const roleSet = options?.roles?.length ? new Set(options.roles) : undefined;
    for (const threadId of threadIds) {
      let list = this.messages.get(threadId) ?? [];
      if (roleSet) list = list.filter((m) => roleSet.has(m.role));
      if (options?.includeArchived === false) list = list.filter((m) => !m.archived);
      result[threadId] = list.length;
    }
    return result;
  }

  async getEntries(threadId: string, options?: { limit?: number; start?: number; roles?: string[]; includeArchived?: boolean }): Promise<Message[]> {
    let list = this.messages.get(threadId) ?? [];
    if (options?.roles?.length) {
      const roleSet = new Set(options.roles);
      list = list.filter((m) => roleSet.has(m.role));
    }
    if (options?.includeArchived === false) {
      list = list.filter((m) => !m.archived);
    }
    const start = options?.start ?? 0;
    const end = options?.limit ? start + options.limit : undefined;
    return [...list].slice(start, end);
  }

  async getLatestTurn(threadId: string): Promise<Turn | undefined> {
    let latest: Turn | undefined;
    for (const turn of this.turns.values()) {
      if (turn.threadId === threadId) {
        if (!latest || turn.createdAt > latest.createdAt) {
          latest = turn;
        }
      }
    }
    return latest;
  }

  async getRecentTurns(
    threadId: string,
    limit: number,
    options?: {status?: Turn['status']; before?: TurnCursor},
  ): Promise<Turn[]> {
    const {status, before} = options ?? {};
    const result: Turn[] = [];
    for (const turn of this.turns.values()) {
      if (turn.threadId !== threadId) continue;
      if (status && turn.status !== status) continue;
      // 游标只取更早的轮次：createdAt 更小，或同毫秒时 id 更小
      if (before) {
        const earlier =
          turn.createdAt < before.createdAt ||
          (turn.createdAt === before.createdAt && turn.id < before.id);
        if (!earlier) continue;
      }
      result.push(turn);
    }
    // 与 DB 实现保持同一排序：createdAt 倒序，同毫秒按 id 倒序
    result.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    return result.slice(0, limit);
  }

  async getEntriesByTurns(turnIds: string[], options?: { includeArchived?: boolean }): Promise<Message[]> {
    if (turnIds.length === 0) return [];
    const ids = new Set(turnIds);
    const all: Message[] = [];
    for (const list of this.messages.values()) {
      for (const m of list) {
        if (ids.has(m.turnId) && !(options?.includeArchived === false && m.archived)) all.push(m);
      }
    }
    all.sort((a, b) => a.createdAt - b.createdAt);
    return all;
  }

  async archiveMessagesByTurns(
    threadId: string,
    turnIds: string[],
    options?: { excludeEntryIds?: string[] },
  ): Promise<void> {
    if (turnIds.length === 0) return;
    const list = this.messages.get(threadId);
    if (!list) return;
    const ids = new Set(turnIds);
    const excluded = new Set(options?.excludeEntryIds ?? []);
    for (const m of list) {
      if (ids.has(m.turnId) && !excluded.has(m.id)) m.archived = true;
    }
  }

}
