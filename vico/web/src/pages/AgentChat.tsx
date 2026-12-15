// 1. React
import { useEffect } from 'react';

// 2. 第三方
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { AssistantRuntimeProvider, Tools, useAui } from '@assistant-ui/react';
import { ChevronDown, MessageSquarePlus, SlidersHorizontal } from 'lucide-react';

// 3. API / Hooks / Store
import { api } from '@/api/client';
import { useAssistantRuntime } from '@/hooks/use-assistant-runtime';
import { ChatScopeProvider } from '@/providers/chat-provider';
import { useAgentSelection } from '@/stores/agent-selection';
import { toolkit } from '@/tools/toolkit';

// 4. UI / 子组件
import { AgentAvatar } from '@/components/agent-avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { ChatPanel } from './chat/ChatPanel';
import { AgentSidePanel } from './agent-chat/AgentSidePanel';

interface AgentSummary {
  id: string;
  name: string;
  avatar_icon?: string;
  avatar_color?: string;
  enabled?: number;
  is_default?: number;
}

interface ThreadSummary {
  id: string;
  title: string | null;
  updatedAt?: number;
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
    queryFn: () => api<ThreadSummary[]>(`/threads?agent_id=${agentId}`),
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
    mutationFn: () => api<ThreadSummary>('/threads', {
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

  const isMain = !!activeThreadId && activeThreadId === mainThread?.threadId;
  // 普通计算即可 —— 不能放在上面的 early return 之后用 useMemo，否则 hooks 数量在
  // loading → loaded 两次渲染间不一致，直接抛 "Rendered more hooks than during previous render"
  const threadList = threads ?? [];
  const mainThreadItem = threadList.find((t) => t.id === mainThread?.threadId);
  const orderedThreads = mainThreadItem
    ? [mainThreadItem, ...threadList.filter((t) => t.id !== mainThreadItem.id)]
    : threadList;

  const headerActions = (
    <div className="flex items-center gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="gap-1 px-2 text-xs">
            <SlidersHorizontal className="size-4" />
            <span className="hidden sm:inline">
              {isMain ? t('thread.main') : t('thread.current')}
            </span>
            <ChevronDown className="size-3 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel>{t('thread.title')}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {orderedThreads.slice(0, 10).map((thread) => (
            <DropdownMenuItem
              key={thread.id}
              onSelect={() => {
                navigate(
                  thread.id === mainThread?.threadId
                    ? `/agents/${agentId}`
                    : `/agents/${agentId}/t/${thread.id}`,
                );
              }}
              className="gap-2"
            >
              <span className="truncate">
                {thread.id === mainThread?.threadId
                  ? t('thread.main')
                  : thread.title || t('threads:newChat')}
              </span>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={creating} onSelect={() => createThread()} className="gap-2">
            <MessageSquarePlus className="size-4" />
            {t('thread.new')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

    </div>
  );

  // 与 /chat 一致：用 -m-6 抵消 Layout main 的 p-6，让顶栏与左侧紧贴内容区边缘
  return (
    <div className="flex h-[calc(100vh)] -m-6">
      <AgentRuntime
        key={activeThreadId}
        agentId={agent.id}
        threadId={activeThreadId}
        activeThreadId={activeThreadId}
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
      />
    </div>
  );
}

interface AgentRuntimeProps {
  agentId: string;
  threadId?: string;
  /** 当前会话 id（可能还没落到路由上），用于右侧面板高亮 */
  activeThreadId?: string;
  headerLeading: React.ReactNode;
  headerActions: React.ReactNode;
  titleOverride: string;
}

/**
 * runtime 必须挂在 key 变化即重建的独立组件里：切会话时整体重建，
 * 避免 assistant-ui 内部状态串会话。
 */
function AgentRuntime({ agentId, threadId, activeThreadId, headerLeading, headerActions, titleOverride }: AgentRuntimeProps) {
  const runtime = useAssistantRuntime({ agentId, threadId });
  const aui = useAui({ tools: Tools({ toolkit }) });

  if (!runtime) {
    return (
      <div className="flex h-full flex-col gap-3 p-6">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-full w-full" />
      </div>
    );
  }

  return (
    <AssistantRuntimeProvider runtime={runtime} aui={aui}>
      <ChatScopeProvider threadId={threadId}>
        <ChatPanel
          threadId={threadId}
          headerLeading={headerLeading}
          headerActions={headerActions}
          titleOverride={titleOverride}
          rightPanel={<AgentSidePanel agentId={agentId} activeThreadId={activeThreadId ?? threadId} />}
        />
      </ChatScopeProvider>
    </AssistantRuntimeProvider>
  );
}
