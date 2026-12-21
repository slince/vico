/**
 * 线程适配器 — 将 assistant-ui 的 ThreadList 和 ThreadHistory 连接到后端 /api/v1/threads。
 *
 * 消息历史不在这里：`@vico/assistant-ui-runtime` 的 chatModel/history adapter
 * 直接消费后端 `AgentMessage[]` 与 ChunkType 流。
 */
import type {RemoteThreadListAdapter, ThreadMessage} from '@assistant-ui/react';
import {createAssistantStream} from 'assistant-stream';
import {api} from '@/api/client';
import {queryClient} from '@/lib/query-client';
import {useAgentSelection} from '@/stores/agent-selection';
import {useWorkspaceSelection} from '@/stores/workspace-selection';

/**
 * 同一草稿的 initialize 任务缓存。
 *
 * assistant-ui 自身（RemoteThreadResource 的 initialize 事件）只会在首条消息发送前调用一次，
 * 但列表/受控切换等路径也可能再次调用，缓存保证同一个草稿只向 /threads 发一次 POST。
 */
const initializeTasks = new Map<string, Promise<{remoteId: string; externalId?: string}>>();

/**
 * 草稿本地 ID → initialize 返回的后端 ID。
 *
 * assistant-ui 的线程列表状态要等 React 提交后才刷新，紧随 initialize 的首条消息请求读不到
 * `remoteId`；而草稿一激活 assistant-ui 就会触发 initialize（发送前不一定等到它完成），
 * 所以这里把结果同步记下来：请求发出时先读这里，读不到再由 `VicoHttpAgent` await 同一任务的缓存。
 */
const initializedThreadIds = new Map<string, string>();

/**
 * 读取某个草稿 initialize 创建出的后端 thread ID。
 *
 * @param localId - 草稿的本地 ID（`__LOCALID_` 前缀）
 * @returns 后端 ID；该草稿尚未 initialize 或创建失败时为 undefined
 */
export function getInitializedThreadId(localId: string): string | undefined {
  return initializedThreadIds.get(localId);
}

/**
 * 后端 thread ID → 归属 Agent ID。
 *
 * 为什么需要：assistant-ui 的线程列表项只有 `custom` 里带得住的元数据，而草稿线程的
 * custom 只有 workspace —— `initialize` 建出真实会话后，列表项直到下一次 `list()` 才会
 * 带上 `agentId`。侧栏「Agent 运行中」指示灯要在线程刚创建、正在跑第一条消息时就亮，
 * 因此这里把已知归属记下来，作为 `custom.agentId` 缺失时的兜底。
 *
 * 只增不减：一个会话的归属不会变，进程内有界（线程数量级），随刷新自然重置。
 */
const threadAgentIds = new Map<string, string>();

/**
 * 读取某个后端 thread 的归属 Agent。
 *
 * @param remoteId - 后端 thread ID
 * @returns Agent ID；未知时 undefined，调用方应回落到线程项自己的 `custom.agentId`
 */
export function getThreadAgentId(remoteId: string | undefined): string | undefined {
  return remoteId ? threadAgentIds.get(remoteId) : undefined;
}

/**
 * 创建适配器，连接后端线程列表。
 *
 * @param agentId - 固定 Agent ID（Agent 详情页测试对话区传入）；Chat 路由不传，
 *                  此时线程列表不按 Agent 过滤，预创建线程的 Agent 取 composer 选中态。
 * @param enabled - 是否启用列表请求（非 Chat 路由关闭，避免全量线程查询）
 * @param getScopeAgentId - 按当前路由实时取 Agent ID（Agent 页返回路径上的 Agent），
 *                          预创建线程时优先于 `agentId` 与 composer 选中态
 */
export function createThreadListAdapter(
  agentId?: string,
  enabled = true,
  getScopeAgentId?: () => string | undefined,
): RemoteThreadListAdapter {
  return {
    async list() {
      // 非启用态（如非 Chat 路由）不发起请求
      if (!enabled) return { threads: [] };
      const params = new URLSearchParams();
      if (agentId) params.set('agent_id', agentId);
      const query = params.toString();
      const data = await api<ThreadItem[]>(`/threads${query ? `?${query}` : ''}`);
      const threads = Array.isArray(data) ? data : [];
      // 顺带把归属登记到 map：侧栏运行指示灯用（详见 getThreadAgentId）
      for (const t of threads) {
        if (t.id && t.agentId) threadAgentIds.set(t.id, t.agentId);
      }
      return {
        threads: threads.map((t) => ({
          status: t.archived ? ('archived' as const) : ('regular' as const),
          remoteId: t.id,
          title: t.title || 'New Chat',
          lastMessageAt: new Date(t.updatedAt),
          // agentId 一并带进 custom：一个 runtime 同时管所有 Agent 的会话，
          // 页面侧需要按归属 Agent 分组/过滤（服务端 list 已按用户维度返回全量）
          custom: { ...t.metadata, agentId: t.agentId },
        })),
      };
    },

    async fetch(threadId: string) {
      const item = await api<ThreadItem>(`/threads/${threadId}`);
      if (item.id && item.agentId) threadAgentIds.set(item.id, item.agentId);
      return {
        status: item.archived ? ('archived' as const) : ('regular' as const),
        remoteId: item.id,
        title: item.title || 'New Chat',
        lastMessageAt: new Date(item.updatedAt),
        custom: { ...item.metadata, agentId: item.agentId },
      };
    },

    /**
     * 新线程初始化 — 首次发送消息前由 assistant-ui 调用（发送前会 await 本方法），
     * 这里先请求后端创建会话拿到真实 thread id，再作为 remoteId 返回。
     *
     * 同时透传 draft custom 里的 workspace（WorkspaceSelectorAction 写入），
     * 后端据此在创建 thread 时一并写入 metadata.workspace，
     * 使新会话无需刷新即可归入正确工作区分组。
     */
    async initialize(
      threadId: string,
      options?: { custom?: Record<string, unknown> },
    ) {
      // 同一个草稿只创建一次：assistant-ui 内部的 initialize 与其它路径可能同时到达这里
      const pending = initializeTasks.get(threadId);
      if (pending) return pending;

      const task = (async () => {
        // 优先级：当前路由的 Agent（Agent 页）> 固定的 Agent > composer 选中态。
        // 路由值同步可得，不受 React effect / store 写入时序影响，切 Agent 时不会用到上一个 Agent。
        const id =
          getScopeAgentId?.() ?? agentId ?? useAgentSelection.getState().selectedAgent?.id;
        if (!id) throw new Error('No agent selected');

        const workspace =
          (options?.custom?.workspace as string | undefined) ??
          useWorkspaceSelection.getState().workspace ??
          undefined;

        const body: { agentId: string; workspace?: string } = { agentId: id };
        if (workspace) body.workspace = workspace;

        const thread = await api<{ id: string }>('/threads', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        // 请求发出时同步读取（详见 getInitializedThreadId）
        initializedThreadIds.set(threadId, thread.id);
        // 草稿列表项的 custom 里没有 agentId，这里先记下归属：
        // 首条消息就在跑时，侧栏的 Agent 运行指示灯不必等下一次 list() 刷新
        threadAgentIds.set(thread.id, id);
        return { remoteId: thread.id, externalId: undefined };
      })();

      initializeTasks.set(threadId, task);
      task.catch(() => {
        if (initializeTasks.get(threadId) === task) initializeTasks.delete(threadId);
      });
      return task;
    },

    async delete(remoteId: string) {
      await api(`/threads/${remoteId}`, { method: 'DELETE' });
    },

    async rename(remoteId: string, newTitle: string) {
      await api(`/threads/${remoteId}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: newTitle }),
      });
      queryClient.invalidateQueries({ queryKey: ['thread', remoteId] });
      queryClient.invalidateQueries({ queryKey: ['threads'] });
    },

    async archive(remoteId: string) {
      await api(`/threads/${remoteId}`, {
        method: 'PATCH',
        body: JSON.stringify({ archived: true }),
      });
      queryClient.invalidateQueries({ queryKey: ['thread', remoteId] });
      queryClient.invalidateQueries({ queryKey: ['threads'] });
    },

    /**
     * 草稿自定义元数据（目前只有 workspace）。
     *
     * assistant-ui 在草稿被乐观 promote（initialize 已发起、remoteId 尚未回填）时会要求 adapter
     * 提供本方法，否则 updateCustom 直接抛错，草稿的 custom 写不进去 —— 表现为新会话首次
     * 出现在「未分组」，刷新后（改由 list() 读后端 metadata）才归位。
     *
     * 这里只做本地占位：assistant-ui 会把 custom 写进列表项（乐观更新已生效），
     * 后端则由首条消息的 config.workspace 在 resolveThread 时回写 thread.metadata。
     */
    async updateCustom(_remoteId: string, _custom?: Record<string, unknown>) {
      // no-op：本地列表项已由 assistant-ui 更新，后端在首条消息时落库
    },

    async unarchive(remoteId: string) {
      await api(`/threads/${remoteId}`, {
        method: 'PATCH',
        body: JSON.stringify({ archived: false }),
      });
      queryClient.invalidateQueries({ queryKey: ['thread', remoteId] });
      queryClient.invalidateQueries({ queryKey: ['threads'] });
    },

    async generateTitle(
      remoteId: string,
      _unstable_messages: readonly ThreadMessage[],
    ) {
      // 后端在首条消息时生成标题；这里读回并把标题追加进流，
      // 使新会话标题无需整体刷新即可更新
      return createAssistantStream(async (controller) => {
        try {
          const item = await api<ThreadItem>(`/threads/${remoteId}`);
          if (item.title) controller.appendText(item.title);
        } catch (e) {
          // 读回失败静默，标题保持 fallback，下次 list 仍会取到后端标题
          console.error("generateTitle:", e)
        }
      });
    },
  };
}

interface ThreadItem {
  id: string;
  title: string;
  /** 是否已归档（对应 assistant-ui 的 archived status） */
  archived: boolean;
  /** 会话归属的 Agent —— 一个 runtime 管所有 Agent 的会话时用于分组 */
  agentId?: string;
  /** 自定义元数据，透传给 assistant-ui 的 RemoteThreadMetadata.custom */
  metadata?: Record<string, unknown>;
  updatedAt: number;
}
