// 1. React
import { useTranslation } from 'react-i18next';

// 2. 第三方
import { useNavigate } from 'react-router-dom';
import { ChevronDown, Folder, SlidersHorizontal } from 'lucide-react';

// 3. UI / 子组件
import { Button } from '@/components/ui/button';
import {
  ThreadPicker,
  type ThreadPickerItem,
  UNGROUPED_WORKSPACE,
  threadWorkspaceOf,
} from '@/components/thread-picker';

/**
 * 会话摘要 — /threads?agent_id= 返回的关键字段（其余字段此处不用）。
 *
 * 与共享的 `ThreadPickerItem` 是同一份结构，保留旧名字避免调用方改动。
 */
export type AgentThreadSummary = ThreadPickerItem;

interface AgentThreadSwitcherProps {
  /** 所属 Agent，用于拼「Agent 会话」路由 */
  agentId: string;
  /**
   * 该 Agent 的默认工作区（个人主页 `~/vico/agents/{id}`）。
   *
   * 后端创建会话时会兜底写入这个路径，语义上仍是「Agent 自己的会话」，
   * 因此与它相同的 workspace 不单独成 tab，统一归入「Agent 会话」。
   */
  agentWorkspace?: string;
  /** 主对话 id — 它的路由是 /agents/:id（不带 /t/:threadId） */
  mainThreadId?: string;
  /** 当前正在看的会话 */
  activeThreadId?: string;
  threads: AgentThreadSummary[];
  /** 新建会话进行中 */
  creating?: boolean;
  onCreate: () => void;
}

/**
 * Agent 对话页顶部的会话切换器。
 *
 * 视觉与交互（工作区分组 tab + 会话列表）由共享的 `ThreadPicker` 提供，这里只负责
 * 本页的跳转规则：绑定了外部 workspace 的会话属于普通 chat 页（`/chat/:threadId`），
 * 未绑定 / 绑定自身主页的属于 Agent 会话（`/agents/:id` 或 `/agents/:id/t/:threadId`）。
 */
export function AgentThreadSwitcher({
  agentId,
  agentWorkspace,
  mainThreadId,
  activeThreadId,
  threads,
  creating,
  onCreate,
}: AgentThreadSwitcherProps) {
  const { t } = useTranslation(['agents', 'threads']);
  const navigate = useNavigate();

  const currentThread = threads.find((thread) => thread.id === activeThreadId);
  const triggerLabel =
    currentThread?.id === mainThreadId
      ? t('agents:thread.main')
      : currentThread?.title || t('agents:thread.current');

  const go = (thread: AgentThreadSummary) => {
    if (threadWorkspaceOf(thread, agentWorkspace) !== UNGROUPED_WORKSPACE) {
      navigate(`/chat/${thread.id}`);
      return;
    }
    navigate(
      thread.id === mainThreadId ? `/agents/${agentId}` : `/agents/${agentId}/t/${thread.id}`,
    );
  };

  return (
    <ThreadPicker
      threads={threads}
      activeThreadId={activeThreadId}
      agentWorkspace={agentWorkspace}
      ungroupedLabel={t('agents:thread.agentSessions')}
      emptyText={t('agents:thread.empty')}
      untitledLabel={t('threads:newChat')}
      onSelect={go}
      resolveTitle={(thread) =>
        thread.id === mainThreadId
          ? t('agents:thread.main')
          : thread.title || t('threads:newChat')
      }
      renderMeta={(thread) => (
        <>
          {threadWorkspaceOf(thread, agentWorkspace) !== UNGROUPED_WORKSPACE && (
            <Folder className="text-muted-foreground size-3 shrink-0" />
          )}
          {thread.id === activeThreadId && (
            <span className="text-muted-foreground shrink-0 text-[10px]">
              {t('agents:thread.current')}
            </span>
          )}
        </>
      )}
      onCreate={onCreate}
      creating={creating}
      createLabel={t('agents:thread.new')}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          title={t('agents:thread.title')}
          className="max-w-56 gap-1 px-2 text-xs"
        >
          <SlidersHorizontal className="size-4 shrink-0" />
          <span className="truncate hidden sm:inline">{triggerLabel}</span>
          <ChevronDown className="size-3 shrink-0 opacity-60" />
        </Button>
      }
    />
  );
}
