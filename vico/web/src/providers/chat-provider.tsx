// 1. React
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';

// 2. Third-party
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AssistantRuntimeProvider,
  Tools,
  useAui,
  useAuiState,
} from '@assistant-ui/react';
import { DevToolsModal } from '@assistant-ui/react-devtools';

// 3. API / Hooks
import { useAssistantRuntime } from '@/hooks/use-assistant-runtime';
import { toolkit } from '@/tools/toolkit';

/** Chat 全局状态上下文 — 供全局 Sidebar（会话列表）与 Chat 页面（聊天区）共享 */
interface ChatContextType {
  /** 当前 URL 中的 threadId（/chat/:threadId），无则为空串 */
  threadId: string;
  /** 是否处于 Chat 路由（/chat 或 /chat/:threadId） */
  isChatRoute: boolean;
  /**
   * 当前对话作用域：
   * - `chat`：/chat 系列路由，由路径推导 threadId；
   * - `agent`：Agent 对话页（/agents/:id、/agents/:id/t/:threadId），由上层显式覆盖；
   * - `none`：其它页面（无对话区）。
   *
   * composer 中的动作按钮按作用域决定是否展示，避免用 pathname 猜。
   */
  scope: ChatScope;
}

export type ChatScope = 'chat' | 'agent' | 'none';

const ChatContext = createContext<ChatContextType | null>(null);

/** Agent 对话页对 chat 上下文的覆盖 —— 只覆盖显式声明的字段 */
interface ChatScopeOverride {
  threadId?: string;
  scope: Extract<ChatScope, 'agent'>;
}

const ChatScopeOverrideContext = createContext<ChatScopeOverride | null>(null);

/**
 * Agent 对话页的作用域覆盖层。
 *
 * 包在 Agent 对话区的根节点上，让复用的 chat 组件（ChatPanel / composer 动作）
 * 拿到正确的 threadId 与作用域，而不必从 pathname 反推（`/agents/:id` 不匹配
 * `/chat` 规则）。
 */
export function ChatScopeProvider({
  threadId,
  children,
}: {
  threadId?: string;
  children: ReactNode;
}) {
  const value = useMemo<ChatScopeOverride>(() => ({ threadId, scope: 'agent' }), [threadId]);
  return (
    <ChatScopeOverrideContext.Provider value={value}>
      {children}
    </ChatScopeOverrideContext.Provider>
  );
}

/** 从 pathname 解析 threadId：/chat/:threadId → threadId，否则返回空串 */
function getThreadIdFromPath(pathname: string): string {
  const match = pathname.match(/^\/chat\/([^/]+)/);
  return match?.[1] ?? '';
}

/**
 * 监听 runtime 主线程切换并同步 URL。
 *
 * 必须在 AssistantRuntimeProvider 内部使用（依赖 useAuiState 上下文）。
 * 仅同步真实后端 ID，跳过本地临时 ID（__LOCALID_ 前缀）。
 */
function ThreadUrlSync() {
  const { threadId } = useChat();
  const navigate = useNavigate();

  // threadItems 为数组，需根据 mainThreadId 查找对应项的 remoteId
  const remoteId = useAuiState((s) => {
    const item = s.threads.threadItems.find((i) => i.id === s.threads.mainThreadId);
    return item?.remoteId;
  });

  // 记录上一次 remoteId，仅在 runtime 主线程切换（remoteId 真正变化）时同步 URL。
  // 否则点击「对话」回到 /chat 时，URL 的 threadId 先变为空、而 runtime 尚未异步
  // 切到新本地线程（remoteId 仍是旧值），会误触发回跳。
  const prevRemoteIdRef = useRef(remoteId);

  useEffect(() => {
    const prev = prevRemoteIdRef.current;
    prevRemoteIdRef.current = remoteId;

    // 仅同步真实后端 ID，跳过本地临时 ID；仅当 remoteId 变化时才同步，避免瞬时回跳
    if (remoteId === prev) return;
    if (remoteId && !remoteId.startsWith('__LOCALID_') && remoteId !== threadId) {
      navigate(`/chat/${remoteId}`, { replace: true });
    }
  }, [remoteId, threadId, navigate]);

  return null;
}

/**
 * Chat 全局 Provider — 只负责线程路由与 AssistantRuntime 的装配，不再感知 Agent。
 *
 * Agent 选择已下沉到聊天区 composer（AgentSelectorAction → config.agentId），
 * 因此 runtime 不再按 Agent 重建、线程列表也不再按 Agent 过滤。
 *
 * 仅在 Chat 路由下创建 runtime，避免其它页面产生多余开销。
 */
export function ChatProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const isChatRoute =
    location.pathname === '/chat' || location.pathname.startsWith('/chat/');
  const threadId = useMemo(
    () => getThreadIdFromPath(location.pathname),
    [location.pathname],
  );

  // 主线程真实 ID 变化（首次对话创建 thread / 切换会话）后回写 URL，并刷新会话列表与标题
  const handleThreadCreated = useCallback(
    (newThreadId: string) => {
      // 已经是当前路由上的会话就不要重复导航 / 失效查询
      if (newThreadId === threadId) return;
      navigate(`/chat/${newThreadId}`, { replace: true });
      queryClient.invalidateQueries({ queryKey: ['threads'] });
      // 服务端已在流式响应前补全会话标题，这里失效单会话查询让顶部 nav 拿到标题
      queryClient.invalidateQueries({ queryKey: ['thread', newThreadId] });
    },
    [navigate, queryClient, threadId],
  );

  const runtime = useAssistantRuntime({
    threadId: threadId || undefined,
    onThreadCreated: handleThreadCreated,
    enabled: isChatRoute,
  });

  const aui = useAui({ tools: Tools({ toolkit }) });

  const value = useMemo<ChatContextType>(
    () => ({ threadId, isChatRoute, scope: isChatRoute ? 'chat' : 'none' }),
    [threadId, isChatRoute],
  );

  return (
    <ChatContext.Provider value={value}>
      {runtime ? (
        <AssistantRuntimeProvider runtime={runtime} aui={aui} i18nIsDynamicList>
          <DevToolsModal />
          <ThreadUrlSync />
          {children}
        </AssistantRuntimeProvider>
      ) : (
        children
      )}
    </ChatContext.Provider>
  );
}

/**
 * 读取 Chat 全局状态，必须在 ChatProvider 内使用。
 *
 * 处于 Agent 对话页的 `ChatScopeProvider` 内时，threadId 与 scope 以覆盖值为准，
 * 这样复用的 chat 组件不必依赖 `/chat` 这样的路径特征。
 */
export function useChat(): ChatContextType {
  const ctx = useContext(ChatContext);
  const override = useContext(ChatScopeOverrideContext);
  if (!ctx) throw new Error('useChat must be used within ChatProvider');

  if (!override) return ctx;

  return {
    ...ctx,
    threadId: override.threadId ?? '',
    scope: override.scope,
  };
}
