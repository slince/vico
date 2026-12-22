/**
 * 历史适配器：接管 assistant-ui 的 `load()`，消息来源是后端 `AgentMessage[]`。
 *
 * 写入方向不做接管 —— 消息由引擎在服务端持久化，客户端 append 只会产生重复数据。
 */
import {ExportedMessageRepository, type ThreadHistoryAdapter} from '@assistant-ui/react';
import type {VicoTransport} from '../types.js';
import {agentMessagesToThreadMessages} from './agent-message-to-thread-message.js';
import {registerEarlierPageLoader, resetEarlierPages, setEarlierPages} from './earlier-pages.js';

/** 本地草稿线程 ID 前缀（assistant-ui 在 initialize 之前使用的前端 ID） */
export const LOCAL_THREAD_ID_PREFIX = '__LOCALID_';

/**
 * 判断 ID 是否是后端真实线程 ID（可安全用于历史/请求）。
 *
 * @param id - assistant-ui 给出的线程 ID
 * @returns 是真实后端 ID 时为 true
 */
export function isRemoteThreadId(id: string | undefined): id is string {
  return !!id && !id.startsWith(LOCAL_THREAD_ID_PREFIX);
}

/** 首屏加载的轮次数量：既控制首屏体量，也是后续翻页的页大小 */
export const DEFAULT_HISTORY_PAGE_SIZE = 20;

export interface HistoryAdapterOptions {
  transport: VicoTransport;
  /** 真实线程 ID；草稿阶段或加载中为 undefined（此时返回空历史，避免串到别的会话） */
  threadId?: string;
  /** 每页轮次数量，默认 {@link DEFAULT_HISTORY_PAGE_SIZE} */
  pageSize?: number;
}

/**
 * 创建历史适配器。
 *
 * @param options - 传输实现与线程 ID
 * @returns 供 `useLocalRuntime` 的 `adapters.history` 使用
 */
export function createHistoryAdapter({
  transport,
  threadId,
  pageSize = DEFAULT_HISTORY_PAGE_SIZE,
}: HistoryAdapterOptions): ThreadHistoryAdapter {
  return {
    // 刻意不设 scopeId：local runtime 在 scope 变化时会清空内存仓库后重新 load，
    // 而新会话的 threadId 是在首条消息前后才从 undefined 变成真实 ID 的，
    // 那一次重置会把刚发出的用户消息清掉。每个线程体各自挂一个 runtime，不需要靠 scope 切会话。
    async load() {
      if (!isRemoteThreadId(threadId)) return ExportedMessageRepository.fromArray([]);
      // 先清空上一轮状态（reset 会连取数依赖一起删掉），再登记本轮的翻页依赖 —— 顺序不能反，
      // 否则刚登记的 loader 会被 reset 擦掉，UI 上「加载更早」点了没反应
      resetEarlierPages(threadId);
      registerEarlierPageLoader(threadId, {transport, pageSize});
      setEarlierPages(threadId, {loading: true});
      const page = await transport.loadMessages(threadId, {turns: pageSize});
      setEarlierPages(threadId, {
        ready: true,
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
        loading: false,
      });
      return ExportedMessageRepository.fromArray(agentMessagesToThreadMessages(page.messages));
    },
    async append() {
      // 服务端已按流式结果持久化，客户端不重复写入
    },
  };
}
