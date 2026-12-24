import { describe, expect, it } from 'vitest';
import { InMemoryThreadStore } from './memory-thread-store.js';

describe('InMemoryThreadStore.createTurn（forkedFrom）', () => {
  it('createTurn 接受 forkedFrom 并返回', async () => {
    const store = new InMemoryThreadStore();
    const turn = await store.createTurn('thread-1', { forkedFrom: { turnId: 'source-turn', version: 3 } });
    expect(turn.forkedFrom).toEqual({ turnId: 'source-turn', version: 3 });
    const fetched = await store.getTurn(turn.id);
    expect(fetched?.forkedFrom).toEqual({ turnId: 'source-turn', version: 3 });
  });

  it('不传 opts 时 forkedFrom 为 null', async () => {
    const store = new InMemoryThreadStore();
    const turn = await store.createTurn('thread-1');
    expect(turn.forkedFrom).toBeNull();
  });
});

describe('InMemoryThreadStore.appendEntries（id 归属）', () => {
  it('落库沿用调用方指定的 id', async () => {
    const store = new InMemoryThreadStore();
    await store.createThread('a', 't', 'thread-1');
    const [m1, m2] = await store.appendEntries([
      { id: 'engine-id-1', threadId: 'thread-1', turnId: 'turn-1', role: 'user', content: 'hi' },
      { id: 'engine-id-2', threadId: 'thread-1', turnId: 'turn-1', role: 'assistant', content: 'yo' },
    ]);

    expect(m1.id).toBe('engine-id-1');
    expect(m2.id).toBe('engine-id-2');

    const entries = await store.getEntries('thread-1');
    expect(entries.map((m) => m.id)).toEqual(['engine-id-1', 'engine-id-2']);
  });
});

describe('InMemoryThreadStore.archiveMessagesByTurns / includeArchived', () => {
  it('archiveMessagesByTurns 软标记整个 turn 的消息；includeArchived:false 排除', async () => {
    const store = new InMemoryThreadStore();
    await store.createThread('a', 't', 'thread-1');
    const [m1, m2] = await store.appendEntries([
      { id: 'm1', threadId: 'thread-1', turnId: 'turn-1', role: 'user', content: 'hi' },
      { id: 'm2', threadId: 'thread-1', turnId: 'turn-2', role: 'assistant', content: 'yo' },
    ]);

    await store.archiveMessagesByTurns('thread-1', ['turn-1']);

    const all = await store.getEntries('thread-1');
    expect(all.map((m) => m.id)).toEqual([m1.id, m2.id]);
    expect(all[0].archived).toBe(true);
    expect(all[1].archived).toBeUndefined();

    const active = await store.getEntries('thread-1', { includeArchived: false });
    expect(active.map((m) => m.id)).toEqual([m2.id]);
  });

  it('getEntriesByTurns 支持 includeArchived 过滤', async () => {
    const store = new InMemoryThreadStore();
    await store.createThread('a', 't', 'thread-1');
    await store.appendEntries([
      { id: 'm1', threadId: 'thread-1', turnId: 'turn-1', role: 'user', content: 'hi' },
      { id: 'm2', threadId: 'thread-1', turnId: 'turn-2', role: 'assistant', content: 'yo' },
    ]);
    await store.archiveMessagesByTurns('thread-1', ['turn-1']);

    const active = await store.getEntriesByTurns(['turn-1', 'turn-2'], { includeArchived: false });
    expect(active.map((m) => m.content)).toEqual(['yo']);
  });

  it('archiveMessagesByTurns 幂等且忽略不存在的 turn', async () => {
    const store = new InMemoryThreadStore();
    await store.createThread('a', 't', 'thread-1');
    await store.appendEntries([
      { id: 'm1', threadId: 'thread-1', turnId: 'turn-1', role: 'user', content: 'hi' },
    ]);
    await store.archiveMessagesByTurns('thread-1', ['turn-1', 'nope']);
    await store.archiveMessagesByTurns('thread-1', ['turn-1']);
    const active = await store.getEntries('thread-1', { includeArchived: false });
    expect(active).toHaveLength(0);
  });
});

describe('InMemoryThreadStore.getRecentTurns（turn 游标分页）', () => {
  it('按 createdAt 倒序返回，游标只取更早的轮次', async () => {
    const store = new InMemoryThreadStore();
    // 显式拉开 createdAt，避免同毫秒干扰
    for (let index = 0; index < 4; index++) {
      const turn = await store.createTurn('thread-1');
      await store.updateTurn(turn.id, { createdAt: 1000 + index });
    }

    // 用真实写入的轮次构造游标场景：最新两页各 2 条，互不重叠
    const firstPage = await store.getRecentTurns('thread-1', 2);
    expect(firstPage).toHaveLength(2);
    const anchor = firstPage[firstPage.length - 1]!;
    const secondPage = await store.getRecentTurns('thread-1', 2, {
      before: { createdAt: anchor.createdAt, id: anchor.id },
    });
    expect(secondPage).toHaveLength(2);
    const ids = new Set([...firstPage, ...secondPage].map((turn) => turn.id));
    expect(ids.size).toBe(4);
    // 第二页必须都比游标更早
    for (const turn of secondPage) {
      expect(
        turn.createdAt < anchor.createdAt ||
          (turn.createdAt === anchor.createdAt && turn.id < anchor.id),
      ).toBe(true);
    }
  });

  it('同一毫秒创建的轮次按 id 倒序，游标不重复不丢', async () => {
    const store = new InMemoryThreadStore();
    const now = Date.now();
    const turns = await Promise.all(
      ['a', 'b', 'c'].map(() => store.createTurn('thread-2')),
    );
    // 抹平毫秒差异，专门验证同毫秒时的 id 兜底排序
    for (const turn of turns) await store.updateTurn(turn.id, { createdAt: now });

    const page1 = await store.getRecentTurns('thread-2', 2);
    const sortedIds = [...turns].map((t) => t.id).sort().reverse();
    expect(page1.map((t) => t.id)).toEqual(sortedIds.slice(0, 2));

    const anchor = page1[page1.length - 1]!;
    const page2 = await store.getRecentTurns('thread-2', 2, {
      before: { createdAt: anchor.createdAt, id: anchor.id },
    });
    expect(page2.map((t) => t.id)).toEqual(sortedIds.slice(2));
  });

  it('status 过滤与游标可以同时生效', async () => {
    const store = new InMemoryThreadStore();
    const running = await store.createTurn('thread-3');
    const done = await store.createTurn('thread-3');
    await store.updateTurn(done.id, { status: 'completed' });

    const onlyDone = await store.getRecentTurns('thread-3', 10, { status: 'completed' });
    expect(onlyDone.map((t) => t.id)).toEqual([done.id]);

    const beforeDone = await store.getRecentTurns('thread-3', 10, {
      status: 'completed',
      before: { createdAt: done.createdAt, id: done.id },
    });
    expect(beforeDone).toHaveLength(0);
    expect(running.id).not.toBe(done.id);
  });
});

describe('InMemoryThreadStore.listThreads 分页 / countThreads', () => {
  it('按 updatedAt 倒序返回，limit/offset 正确切片', async () => {
    const store = new InMemoryThreadStore();
    await store.createThread('agent-a', 'a1', 't1', { userId: 'u1' });
    await store.createThread('agent-a', 'a2', 't2', { userId: 'u1' });
    await store.createThread('agent-b', 'b1', 't3', { userId: 'u1' });
    // 显式拉开 updatedAt，避免同毫秒导致排序不确定
    await new Promise((r) => setTimeout(r, 2));
    await store.updateThread('t1', { title: 'updated' });

    const all = await store.listThreads({ userId: 'u1' });
    expect(all[0].id).toBe('t1');

    expect((await store.listThreads({ userId: 'u1', limit: 2 })).map((t) => t.id))
      .toEqual(all.slice(0, 2).map((t) => t.id));
    expect((await store.listThreads({ userId: 'u1', limit: 2, offset: 2 })).map((t) => t.id))
      .toEqual(all.slice(2).map((t) => t.id));
    expect(await store.listThreads({ userId: 'u1', limit: 2, offset: 9 })).toEqual([]);
  });

  it('countThreads 与筛选一致', async () => {
    const store = new InMemoryThreadStore();
    await store.createThread('agent-a', 'a1', 't1', { userId: 'u1' });
    await store.createThread('agent-a', 'a2', 't2', { userId: 'u1' });
    await store.createThread('agent-b', 'b1', 't3', { userId: 'u2' });

    expect(await store.countThreads({ userId: 'u1' })).toBe(2);
    expect(await store.countThreads({ agentId: 'agent-a' })).toBe(2);
    expect(await store.countThreads({ agentId: 'agent-b', userId: 'u1' })).toBe(0);
    expect(await store.countThreads()).toBe(3);
  });
});

describe('InMemoryThreadStore.countEntriesByThread', () => {
  it('批量返回各线程消息数，无消息线程不出现', async () => {
    const store = new InMemoryThreadStore();
    await store.createThread('a', 't1', 't1');
    await store.createThread('a', 't2', 't2');
    await store.appendEntries([
      { id: 'm1', threadId: 't1', turnId: 'turn-1', role: 'user', content: 'hi' },
      { id: 'm2', threadId: 't1', turnId: 'turn-1', role: 'assistant', content: 'yo' },
    ]);

    expect(await store.countEntriesByThread(['t1', 't2'])).toEqual({ t1: 2, t2: 0 });
    expect(await store.countEntriesByThread(['t1'], { roles: ['user'] })).toEqual({ t1: 1 });
    expect(await store.countEntriesByThread([])).toEqual({});
  });
});
