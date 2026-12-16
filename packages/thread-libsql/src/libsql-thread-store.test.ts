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
});
