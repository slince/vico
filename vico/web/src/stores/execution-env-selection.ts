/**
 * 执行环境选择 Store。
 *
 * `null` 表示本机（master 所在机器），字符串表示某台已连上来的远端环境。
 * 用 zustand 而非 React context：composer 里的选择器与会话列表分组属于不同子树，
 * 需要跨组件共享同一份「当前选中的执行环境」。
 *
 * 注意：这里只是**界面上的当前选择**，事实来源是 `thread.metadata.executionEnvId`
 * （随每次请求下发，服务端按参数回写）。切换会话时由 chat 侧把会话记录值同步回来。
 */
import { create } from 'zustand';

interface ExecutionEnvSelectionState {
  /** 当前选中的执行环境；null 表示本机 */
  envId: string | null;
  /** 更新选择 */
  setEnvId: (envId: string | null) => void;
}

export const useExecutionEnvSelection = create<ExecutionEnvSelectionState>((set) => ({
  envId: null,
  setEnvId: (envId) => set({ envId }),
}));
