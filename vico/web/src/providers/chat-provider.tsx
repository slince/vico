// 1. React
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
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
  /** 当前会话的真实 ID（chat 路由取自路径，Agent 页由页面推入） */
  threadId: string;
  /** 是否处于 Chat 路由（/chat 或 /chat/:threadId）—— 侧栏会话列表以此为准 */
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
  /**
   * 当前作用域绑定的 Agent ID。
   *
   * - Agent 页：路由上的 Agent（`/agents/:id`），对话归属由路径决定；
   * - Chat 路由：空串，归属由 composer 的 Agent 选中态决定。
   *
   * composer 的 AgentSelectorAction 用它注册 modelContext 的 `config.agentId`，
   * 这是 Agent 页唯一可靠的 agentId 来源（那里看不到也无需展示选择器）。
   */
  agentId: string;
  /**
   * 当前是否挂载了 runtime。
   *
   * 只有对话路由（`/chat/*`、`/agents/*`）才有；其它页面 ChatProvider 直接透传
   * children，`useAuiState` 之类的 runtime 态 hook 会抛错。侧栏据此决定是否渲染
   * 依赖 runtime 的 UI（如 Agent 运行指示灯）。
   */
  hasRuntime: boolean;
  /**
   * Agent 对话页把「当前会话的真实 ID」推给 runtime。
   *
   * `/agents/:id` 的路径里没有 threadId（主对话 ID 由后端返回），runtime 的
   * 受控 threadId 只能由页面主动推入；chat 路由不使用该入口。
   */
  registerAgentThread: (threadId: string) => void;
}

export type ChatScope = 'chat' | 'agent' | 'none';

const ChatContext = createContext<ChatContextType | null>(null);

/** Agent 对话页对 chat 上下文的覆盖 —— 只覆盖显式声明的字段 */
interface ChatScopeOverride {
  threadId?: string;
  agentId?: string;
  scope: Extract<ChatScope, 'agent'>;
}

const ChatScopeOverrideContext = createContext<ChatScopeOverride | null>(null);

/**
 * Agent 对话页的作用域覆盖层。
 *
 * 包在 Agent 对话区的根节点上，让复用的 chat 组件（ChatPanel / composer 动作）
 * 拿到正确的 threadId 与作用域，而不必从 pathname 反推（`/agents/:id` 不匹配
 * `/chat` 规则）。
 *
 * 同时把 threadId 推给 ChatProvider —— runtime 由 Layout 层统一持有，Agent 页
 * 不再自建（自建会让「切会话 / 切 Agent / 离开路由」都销毁 runtime，正在流的
 * run 随之中断）。
 */
export function ChatScopeProvider({
  threadId,
  agentId,
  children,
}: {
  threadId?: string;
  agentId?: string;
  children: ReactNode;
}) {
  // 用 useContext 而非 useChat：本组件可能被渲染在未激活 runtime 的过渡态里
  const registerAgentThread = useContext(ChatContext)?.registerAgentThread;
  const nextThreadId = threadId ?? '';

  useEffect(() => {
    registerAgentThread?.(nextThreadId);
  }, [registerAgentThread, nextThreadId]);

  const value = useMemo<ChatScopeOverride>(
    () => ({ threadId, agentId, scope: 'agent' }),
    [threadId, agentId],
  );
  return (
    <ChatScopeOverrideContext.Provider value={value}>
      {children}
    </ChatScopeOverrideContext.Provider>
  );
}

/** 从 pathname 解析 Agent ID：/agents/:id（可带 /t/:threadId）→ agentId，否则返回空串 */
function getAgentIdFromPath(pathname: string): string {
  const match = pathname.match(/^\/agents\/([^/]+)/);
  return match?.[1] ?? '';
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
 * 只在 `chat` 作用域生效：Agent 页有自己的路由形态（/agents/:id/t/:threadId），
 * 由页面自己导航，这里越权回跳会把用户从 Agent 页踢回 /chat。
 */
function ThreadUrlSync() {
  const { threadId, scope } = useChat();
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

    if (scope !== 'chat') return;
    // 仅同步真实后端 ID，跳过本地临时 ID；仅当 remoteId 变化时才同步，避免瞬时回跳
    if (remoteId === prev) return;
    if (remoteId && !remoteId.startsWith('__LOCALID_') && remoteId !== threadId) {
      navigate(`/chat/${remoteId}`, { replace: true });
    }
  }, [remoteId, threadId, navigate, scope]);

  return null;
}

/**
 * Chat 全局 Provider — 负责线程路由与 AssistantRuntime 的装配。
 *
 * Agent 选择已下沉到聊天区 composer（AgentSelectorAction → config.agentId），
 * 因此 runtime 不按 Agent 重建、线程列表也不按 Agent 过滤：一个 runtime 同时管
 * `/chat` 与所有 Agent 对话页的会话，靠 assistant-ui 的 backgroundThreads 让
 * 「切会话 / 切 Agent」都不销毁正在跑的流。
 *
 * 仍然只在对话路由（`/chat/*`、`/agents/*`）创建 runtime，其它页面不产生多余
 * 的线程列表请求与常驻 store。
 */
export function ChatProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const isChatRoute =
    location.pathname === '/chat' || location.pathname.startsWith('/chat/');
  const agentId = getAgentIdFromPath(location.pathname);
  const isAgentRoute = agentId !== '';
  const isChatSurface = isChatRoute || isAgentRoute;

  // Agent 页把主对话 ID 推进来（`/agents/:id` 的路径里没有 threadId）
  const [agentThreadId, setAgentThreadId] = useState('');
  const registerAgentThread = useCallback((id: string) => setAgentThreadId(id), []);

  const pathThreadId = useMemo(
    () => getThreadIdFromPath(location.pathname),
    [location.pathname],
  );
  // chat 作用域以路径为准；Agent 作用域以页面推入的 ID 为准（路径里可能没有）
  const threadId = isAgentRoute ? agentThreadId : pathThreadId;
  const scope: ChatScope = isAgentRoute ? 'agent' : isChatRoute ? 'chat' : 'none';

  // 主线程真实 ID 变化（首次对话创建 thread / 切换会话）后回写 URL，并刷新会话列表与标题
  const handleThreadCreated = useCallback(
    (newThreadId: string) => {
      // 已经是当前路由上的会话就不要重复导航 / 失效查询
      const currentThreadId = isAgentRoute ? agentThreadId : pathThreadId;
      if (newThreadId === currentThreadId) return;

      queryClient.invalidateQueries({ queryKey: ['threads'] });
      // 服务端已在流式响应前补全会话标题，这里失效单会话查询让顶部 nav 拿到标题
      queryClient.invalidateQueries({ queryKey: ['thread', newThreadId] });

      // 不同作用域有不同的 URL 形态，不能一律回 /chat
      if (isAgentRoute) {
        navigate(`/agents/${agentId}/t/${newThreadId}`, { replace: true });
        queryClient.invalidateQueries({ queryKey: ['agent', agentId, 'threads'] });
      } else {
        navigate(`/chat/${newThreadId}`, { replace: true });
      }
    },
    [navigate, queryClient, isAgentRoute, agentId, agentThreadId, pathThreadId],
  );

  // 路由上的 Agent ID 用 ref 暴露给 runtime：取值必须在调用当刻（切 Agent 后立刻发送
  // 也要拿到新 Agent），但又不能进任何 useMemo 依赖，否则重建 runtime 会打断正在跑的流。
  const agentIdRef = useRef(agentId);
  agentIdRef.current = agentId;
  const getScopeAgentId = useCallback(() => agentIdRef.current || undefined, []);

  const runtime = useAssistantRuntime({
    threadId: threadId || undefined,
    onThreadCreated: handleThreadCreated,
    enabled: isChatSurface,
    getScopeAgentId,
  });

  const aui = useAui({ tools: Tools({ toolkit }) });

  const value = useMemo<ChatContextType>(
    () => ({
      threadId,
      agentId,
      isChatRoute,
      scope,
      hasRuntime: runtime !== null,
      registerAgentThread,
    }),
    [threadId, agentId, isChatRoute, scope, runtime, registerAgentThread],
  );

  return (
    <ChatContext.Provider value={value}>
      {runtime ? (
        <AssistantRuntimeProvider runtime={runtime} aui={aui} i18nIsDynamicList>
          {/* 调试面板只在 /chat 出现：Agent 页复用的同一 runtime 不需要额外浮层 */}
          {isChatRoute && <DevToolsModal />}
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
    agentId: override.agentId ?? ctx.agentId,
    scope: override.scope,
  };
}
