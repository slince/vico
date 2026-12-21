/**
 * 侧栏 Agent 列表的「有会话正在跑」标记。
 *
 * 与 `/chat` 会话列表的转圈同源：都读 assistant-ui 线程项的 `isRunning`
 * （`thread-list.aui.tsx` 用 `s.threadListItem.isRunning`，这里用 `s.threads.threadItems`）。
 * 归属靠 `custom.agentId`，缺失时由 thread-adapter 的登记兜底。
 *
 * 注意：本组件必须在 AssistantRuntimeProvider 内部渲染。父级要用
 * `useChat().hasRuntime` 判断后条件挂载 —— 非对话路由没有 runtime，
 * `useAuiState` 会抛错。
 */
import {useTranslation} from 'react-i18next';
import {Loader2} from 'lucide-react';
import {cn} from '@/lib/utils';
import {useRunningAgentIds} from '@/hooks/use-running-agents';

interface AgentRunningMarkProps {
  agentId: string;
  className?: string;
}

/** 行内标记（展开态二级列表）—— 与线程列表的转圈样式一致 */
export function AgentRunningMark({agentId, className}: AgentRunningMarkProps) {
  const {t} = useTranslation('assistant');
  const running = useRunningAgentIds().has(agentId);
  if (!running) return null;

  return (
    <>
      <Loader2
        aria-hidden
        data-slot="aui-agent-running-mark"
        className={cn('text-muted-foreground size-3.5 shrink-0 animate-spin', className)}
      />
      <span className="sr-only">{t('threadList.running')}</span>
    </>
  );
}

/** 角标（折叠态头像带）—— 头像右上角的小转圈，位置紧张时也能看出来 */
export function AgentRunningBadge({agentId}: AgentRunningMarkProps) {
  const running = useRunningAgentIds().has(agentId);
  if (!running) return null;

  return (
    <span
      aria-hidden
      data-slot="aui-agent-running-badge"
      className="bg-sidebar absolute -top-0.5 -right-0.5 flex size-3 items-center justify-center rounded-full"
    >
      <Loader2 className="text-primary size-2.5 animate-spin" />
    </span>
  );
}
