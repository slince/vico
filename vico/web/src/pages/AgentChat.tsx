// 1. React
import { useEffect } from 'react';

// 2. 第三方
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';

// 3. API / Hooks / Store
import { api } from '@/api/client';
import { usePersistedState } from '@/hooks/use-persisted-state';
import { ChatScopeProvider } from '@/providers/chat-provider';
import { useAgentSelection } from '@/stores/agent-selection';

// 4. UI / 子组件
import { AgentAvatar } from '@/components/agent-avatar';
import { Skeleton } from '@/components/ui/skeleton';
import { ChatPanel } from './chat/ChatPanel';
import { AgentSidePanel } from './agent-chat/AgentSidePanel';
import {
  AgentThreadSwitcher,
  type AgentThreadSummary,
} from './agent-chat/AgentThreadSwitcher';

interface AgentSummary {
  id: string;
  name: string;
  /** 默认工作区（个人主页绝对路径）—— 用它区分「Agent 自己的会话」与外部工作区会话 */
  workspace?: string;
  avatar_icon?: string;
  avatar_color?: string;
  enabled?: number;
  is_default?: number;
}

/**
 * 单个 Agent 的对话页。
 *
 * 路由：
 * - `/agents/:id`           → 该 Agent 的主对话（首访时后端建好并绑定）
 * - `/agents/:id/t/:threadId` → 该 Agent 下的任意会话（主对话或用户新建的会话）
 *
 * 与 `/chat` 的区别：ChatProvider 只在 `/chat` 挂载 runtime，这里自建 runtime 并
 * 通过 `agentId` 固定对话所属 Agent。
 */
export default function AgentChat() {
  // agents 为默认命名空间；跨命名空间取会话文案需显式带前缀（threads:xxx）
  const { t } = useTranslation(['agents', 'threads']);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { id: agentId, threadId: routeThreadId } = useParams<{ id: string; threadId?: string }>();
  const setSelectedAgent = useAgentSelection((s) => s.setSelectedAgent);

  // 右侧面板展开态 — 与 /chat 一样持久化，刷新后保持用户的取舍
  const [panelOpen, setPanelOpen] = usePersistedState<boolean>('agent_side_panel_open', true);

  const { data: agent, isLoading: agentLoading } = useQuery({
    queryKey: ['agent', agentId],
    queryFn: () => api<AgentSummary>(`/agents/${agentId}`),
    enabled: !!agentId,
  });

  // 主对话：进入 `/agents/:id` 时用它兜底，同时用于「主对话」标记
  const { data: mainThread, isLoading: mainLoading } = useQuery({
    queryKey: ['agent', agentId, 'main-thread'],
    queryFn: () => api<{ threadId: string }>(`/agents/${agentId}/main-thread`),
    enabled: !!agentId,
    staleTime: Infinity,
  });

  const { data: threads } = useQuery({
    queryKey: ['agent', agentId, 'threads'],
    queryFn: () => api<AgentThreadSummary[]>(`/threads?agent_id=${agentId}`),
    enabled: !!agentId,
  });

  const activeThreadId = routeThreadId ?? mainThread?.threadId;

  // 把当前 Agent 同步到 composer 的 Agent 选择器，保证新建会话时带上同一个 Agent
  useEffect(() => {
    if (agent) {
      setSelectedAgent(agent as never);
    }
  }, [agent, setSelectedAgent]);

  const { mutate: createThread, isPending: creating } = useMutation({
    mutationFn: () => api<AgentThreadSummary>('/threads', {
      method: 'POST',
      body: JSON.stringify({ agentId }),
    }),
    onSuccess: (thread) => {
      queryClient.invalidateQueries({ queryKey: ['agent', agentId, 'threads'] });
      navigate(`/agents/${agentId}/t/${thread.id}`);
    },
  });

  if (agentLoading || mainLoading) {
    return (
      <div className="flex h-full flex-col gap-3 p-6">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-full w-full" />
      </div>
    );
  }

  if (!agent) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {t('notFound')}
      </div>
    );
  }

  const threadList = threads ?? [];

  const headerActions = (
    <div className="flex items-center gap-1">
      <AgentThreadSwitcher
        agentId={agent.id}
        agentWorkspace={agent.workspace}
        mainThreadId={mainThread?.threadId}
        activeThreadId={activeThreadId}
        threads={threadList}
        creating={creating}
        onCreate={() => createThread()}
      />
    </div>
  );

  // 与 /chat 一致：用 -m-6 抵消 Layout main 的 p-6，让顶栏与左侧紧贴内容区边缘
  //
  // runtime 由 Layout 层的 ChatProvider 统一持有（不按 Agent / threadId 重建）：
  // 切会话、切 Agent 都只是切主线程，正在跑的 run 不会被卸载中断。
  return (
    <div className="flex h-[calc(100vh)] -m-6">
      <ChatScopeProvider threadId={activeThreadId} agentId={agent.id}>
        <ChatPanel
          threadId={activeThreadId}
          headerActions={headerActions}
          headerLeading={
            <AgentAvatar
              icon={agent.avatar_icon}
              color={agent.avatar_color}
              name={agent.name}
              className="size-7"
            />
          }
          titleOverride={agent.name}
          rightPanel={
            <AgentSidePanel
              agentId={agent.id}
              activeThreadId={activeThreadId}
              onClose={() => setPanelOpen(false)}
            />
          }
          rightPanelOpen={panelOpen}
          onToggleRightPanel={() => setPanelOpen((open) => !open)}
        />
      </ChatScopeProvider>
    </div>
  );
}
