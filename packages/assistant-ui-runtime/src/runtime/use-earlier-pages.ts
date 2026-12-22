/**
 * 历史翻页 hook：向上加载更早的轮次。
 *
 * 为什么需要自己实现：`useLocalRuntime` 的线程核心没有 `hasEarlier` / `loadEarlier`
 * （那是 external store 的能力），而翻页本身只是「再拉一页 → 与当前消息拼起来 → 重新导入仓库」。
 *
 * 约束：
 * - 只在空闲（非运行中）时加载：`thread.import()` 会整体替换消息仓库，流式过程中替换会打断输出；
 * - 以 turn 为单位分页，同一轮的多条 assistant 消息不会被切到两页；
 * - 拼接用 `fromBranchableArray` 保留 parentId 链，编辑/重生成的分支信息不丢。
 */
import {useCallback, useSyncExternalStore} from 'react';
import {useAui, useAuiState} from '@assistant-ui/react';
import {agentMessagesToThreadMessages} from '../history/agent-message-to-thread-message.js';
import {isRemoteThreadId} from '../history/history-adapter.js';
import {
  getEarlierPageLoader,
  getEarlierPages,
  mergeEarlierMessages,
  setEarlierPages,
  subscribeEarlierPages,
  type EarlierPagesState,
} from '../history/earlier-pages.js';

const EMPTY_STATE: EarlierPagesState = {ready: false, hasMore: false, loading: false};

export interface UseEarlierPagesResult extends EarlierPagesState {
  /** 加载更早一页；无更多、正在加载或线程运行中时为空操作 */
  loadEarlier: () => Promise<void>;
}

/**
 * 订阅当前线程的历史翻页状态。
 *
 * 必须在线程作用域内使用（读的是该线程条目的 remoteId）。
 */
export function useEarlierPages(): UseEarlierPagesResult {
  const aui = useAui();
  const remoteId = useAuiState((state) => state.threadListItem?.remoteId);
  const threadId = isRemoteThreadId(remoteId) ? remoteId : undefined;

  const state = useSyncExternalStore(
    subscribeEarlierPages,
    () => getEarlierPages(threadId),
    () => EMPTY_STATE,
  );

  const loadEarlier = useCallback(async () => {
    if (!threadId) return;
    const snapshot = getEarlierPages(threadId);
    const loader = getEarlierPageLoader(threadId);
    if (snapshot.loading || !snapshot.hasMore || !snapshot.nextCursor) return;
    if (!loader) {
      // 首屏历史还没登记取数依赖（正常不会发生，一旦发生必须留痕，否则点击完全静默）
      console.warn('[vico] load earlier messages: page loader not registered', {threadId});
      return;
    }
    // 运行中不翻页：import 会替换整个消息仓库，正在流式的消息会丢
    if (aui.thread.getState().isRunning) return;

    setEarlierPages(threadId, {loading: true, error: undefined});
    try {
      const page = await loader.transport.loadMessages(threadId, {
        turns: loader.pageSize,
        beforeTurnId: snapshot.nextCursor,
      });
      const earlier = agentMessagesToThreadMessages(page.messages);
      aui.thread.import(mergeEarlierMessages(aui.thread.export(), earlier));
      setEarlierPages(threadId, {
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
        loading: false,
        error: undefined,
      });
    } catch (error) {
      setEarlierPages(threadId, {
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      });
      console.error('[vico] load earlier messages failed', error);
    }
  }, [aui, threadId]);

  return {...state, loadEarlier};
}
