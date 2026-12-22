/**
 * 回归用例：首屏 load() 之后必须留下可用的取数依赖。
 *
 * 曾经的 bug：`load()` 里先 `registerEarlierPageLoader` 再 `resetEarlierPages`，
 * reset 顺手把 loader 删掉 —— 状态里 hasMore 为 true、按钮也显示，
 * 但点击时 `getEarlierPageLoader` 取不到 loader，翻页静默失败。
 */
import {describe, expect, it, beforeEach} from 'vitest';
import {createHistoryAdapter} from './history-adapter.js';
import {getEarlierPageLoader, getEarlierPages, resetEarlierPages} from './earlier-pages.js';
import type {VicoTransport} from '../types.js';

const THREAD_ID = 'thread-regression-loader';

function createTransport(): VicoTransport {
  return {
    async loadMessages() {
      return {
        messages: [],
        hasMore: true,
        nextCursor: 'turn-oldest',
      };
    },
  } as unknown as VicoTransport;
}

describe('createHistoryAdapter load()', () => {
  beforeEach(() => {
    resetEarlierPages(THREAD_ID);
  });

  it('首屏加载后登记翻页依赖并带上游标', async () => {
    const transport = createTransport();
    const history = createHistoryAdapter({transport, threadId: THREAD_ID, pageSize: 5});

    await history.load();

    expect(getEarlierPageLoader(THREAD_ID)).toMatchObject({transport, pageSize: 5});
    expect(getEarlierPages(THREAD_ID)).toMatchObject({
      ready: true,
      hasMore: true,
      nextCursor: 'turn-oldest',
      loading: false,
    });
  });
});
