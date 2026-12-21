/**
 * 「哪些 Agent 有会话正在跑」—— 侧栏 Agent 列表的运行指示灯用。
 *
 * 数据来自 assistant-ui 的线程列表状态：每个线程项都有 `isRunning`（由该线程体的
 * `thread.isRunning` 回写）。因为 `backgroundThreads` 让访问过的线程体常驻，
 * 切走之后 `isRunning` 仍然是 true —— 这正好是「会话进行中」想要的语义。
 *
 * 归属靠 `custom.agentId`（thread-adapter 的 list/fetch 写入），缺失时回落到
 * thread-adapter 的模块级登记（草稿刚 initialize 完、列表还没刷新时）。
 *
 * 限制：前端只在「当前浏览器里自己发起并仍在内存中的 run」上知道运行态。
 * 刷新页面、换标签页、别处设备发起的 run 都不会亮（需要服务端 reattach 才能覆盖）。
 */
import {useMemo} from 'react';
import {useAuiState} from '@assistant-ui/react';
import {getThreadAgentId} from '@/lib/thread-adapter';

/**
 * 订阅运行中的 Agent 集合。
 *
 * 必须在 AssistantRuntimeProvider 内部调用（`useAuiState` 依赖它）；非对话路由没有
 * runtime，调用方要先确认上下文可用（`useChat().hasRuntime`）。
 *
 * @returns 至少有一个会话在运行的 Agent ID 集合；无运行时返回空集合
 */
export function useRunningAgentIds(): ReadonlySet<string> {
  // 选择器必须返回原始值：返回新建的 Set / 数组会让 Object.is 每次都不等，
  // 组件就会被任何一次 store 更新重渲。因此先拼成排序后的逗号串，再在下面还原。
  const key = useAuiState((s) =>
    s.threads.threadItems
      .filter((t) => t.isRunning)
      .map((t) => {
        const custom = t.custom?.agentId;
        return typeof custom === 'string' && custom ? custom : (getThreadAgentId(t.remoteId) ?? '');
      })
      .filter((id) => id !== '')
      .sort()
      .join(','),
  );

  return useMemo(() => new Set(key ? key.split(',') : []), [key]);
}
