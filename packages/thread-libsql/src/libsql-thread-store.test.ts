import { describe, expect, it, beforeAll } from 'vitest';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import * as schema from './schema.js';
import { ensureThreadTables } from './migrate.js';
import { LibSqlThreadStore } from './libsql-thread-store.js';

describe('LibSqlThreadStore archiveMessagesByTurns / includeArchived', () => {
  let store: LibSqlThreadStore;
  beforeAll(async () => {
    const client = createClient({ url: ':memory:' });
    const db = drizzle(client, { schema });
    await ensureThreadTables(db as never);
    store = new LibSqlThreadStore({ db: db as never });
  });

  it('archiveMessagesByTurns 软标记；includeArchived:false 排除', async () => {
    await store.createThread('a', 't', 'thread-1');
    const [m1, m2] = await store.appendEntries([
      { id: 'm1', threadId: 'thread-1', turnId: 'turn-1', role: 'user', content: 'hi' },
      { id: 'm2', threadId: 'thread-1', turnId: 'turn-2', role: 'assistant', content: 'yo' },
    ]);
    await store.archiveMessagesByTurns('thread-1', ['turn-1']);
    const active = await store.getEntries('thread-1', { includeArchived: false });
    expect(active.map((m) => m.id)).toEqual([m2.id]);
    const byTurn = await store.getEntriesByTurns(['turn-1', 'turn-2'], { includeArchived: false });
    expect(byTurn.map((m) => m.id)).toEqual([m2.id]);
  });
});

describe('LibSqlThreadStore listThreads 过滤条件', () => {
  let store: LibSqlThreadStore;
  beforeAll(async () => {
    const client = createClient({ url: ':memory:' });
    const db = drizzle(client, { schema });
    await ensureThreadTables(db as never);
    store = new LibSqlThreadStore({ db: db as never });

    await store.createThread('agent-a', 'a1', 't-a1', { userId: 'u1' });
    await store.createThread('agent-a', 'a2', 't-a2', { userId: 'u1' });
    await store.createThread('agent-b', 'b1', 't-b1', { userId: 'u1' });
    await store.createThread('agent-a', 'other', 't-other', { userId: 'u2' });
  });

  it('agentId + userId 同时生效（后者不得覆盖前者）', async () => {
    const rows = await store.listThreads({ agentId: 'agent-a', userId: 'u1' });
    expect(rows.map((r) => r.id).sort()).toEqual(['t-a1', 't-a2']);
  });

  it('单独按 agentId / userId 过滤', async () => {
    expect((await store.listThreads({ agentId: 'agent-b' })).map((r) => r.id)).toEqual(['t-b1']);
    expect((await store.listThreads({ userId: 'u2' })).map((r) => r.id)).toEqual(['t-other']);
  });

  it('无过滤时返回全部', async () => {
    expect((await store.listThreads()).length).toBe(4);
  });

  it('limit/offset 分页：按 updatedAt 倒序切片', async () => {
    const all = await store.listThreads({ userId: 'u1' });
    expect(all.length).toBe(3);

    const firstPage = await store.listThreads({ userId: 'u1', limit: 2 });
    expect(firstPage.map((r) => r.id)).toEqual(all.slice(0, 2).map((r) => r.id));

    const secondPage = await store.listThreads({ userId: 'u1', limit: 2, offset: 2 });
    expect(secondPage.map((r) => r.id)).toEqual(all.slice(2).map((r) => r.id));

    // 越界页返回空数组而不是全部
    expect(await store.listThreads({ userId: 'u1', limit: 2, offset: 10 })).toEqual([]);
  });

  it('countThreads 与过滤条件一致，且不受 limit/offset 影响', async () => {
    expect(await store.countThreads({ userId: 'u1' })).toBe(3);
    expect(await store.countThreads({ agentId: 'agent-a', userId: 'u1' })).toBe(2);
    expect(await store.countThreads()).toBe(4);
  });
});

describe('LibSqlThreadStore countEntriesByThread', () => {
  let store: LibSqlThreadStore;
  beforeAll(async () => {
    const client = createClient({ url: ':memory:' });
    const db = drizzle(client, { schema });
    await ensureThreadTables(db as never);
    store = new LibSqlThreadStore({ db: db as never });

    await store.createThread('a', 't1', 't1', { userId: 'u1' });
    await store.createThread('a', 't2', 't2', { userId: 'u1' });
    await store.createThread('a', 't3', 't3', { userId: 'u1' });
    await store.appendEntries([
      { id: 't1-m1', threadId: 't1', turnId: 'turn-1', role: 'user', content: 'hi' },
      { id: 't1-m2', threadId: 't1', turnId: 'turn-1', role: 'assistant', content: 'yo' },
      { id: 't2-m1', threadId: 't2', turnId: 'turn-2', role: 'user', content: 'hi' },
    ]);
    // t3 没有任何消息，验证「未出现在结果里 = 0 条」
  });

  it('一次查询返回各线程消息数，无消息的线程不出现', async () => {
    const counts = await store.countEntriesByThread(['t1', 't2', 't3']);
    expect(counts).toEqual({ t1: 2, t2: 1 });
  });

  it('按 roles 过滤，与 getEntries 的计数保持一致', async () => {
    const counts = await store.countEntriesByThread(['t1'], { roles: ['user'] });
    expect(counts).toEqual({ t1: 1 });
    const entries = await store.getEntries('t1', { roles: ['user'] });
    expect(entries.length).toBe(1);
  });

  it('includeArchived:false 排除已归档条目；空入参返回空对象', async () => {
    await store.archiveMessagesByTurns('t1', ['turn-1']);
    const counts = await store.countEntriesByThread(['t1'], { includeArchived: false });
    expect(counts).toEqual({});
    expect(await store.countEntriesByThread([])).toEqual({});
  });
});
