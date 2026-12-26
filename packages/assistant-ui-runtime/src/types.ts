/**
 * 包对外类型：传输层协议与 runtime 选项。
 *
 * 设计约束（与产品方约定）：
 * - 流式协议直接复用引擎的 `ChunkType`，不另立事件 schema；
 * - 请求 / 历史消息直接复用 `AgentMessage`（含 id 与 turnId），不另立消息格式；
 * - 线程列表由宿主注入 adapter（web 侧依赖 react-query 失效逻辑与业务 store，不放进本包）。
 */
import type {AgentMessage} from '@vico/model';
import type {ChunkType} from '@vico/stream';
import type {
  AssistantRuntime,
  AttachmentAdapter,
  DictationAdapter,
  RemoteThreadListAdapter,
} from '@assistant-ui/react';

/** 一次 run 的运行配置（透传给后端 forwardedProps） */
export interface VicoRunConfig {
  modelName?: string;
  reasoningEffort?: string;
  approvalMode?: string;
  workspace?: string;
  /** 执行环境 id；`null` 表示本机，缺省表示「沿用会话已记录的环境」 */
  executionEnvId?: string | null;
}

/** 审批决议载荷：恢复执行时回传（与后端 resumeToModelMessages 对齐） */
export interface VicoApprovalResume {
  approvalId: string;
  approved: boolean;
  reason?: string;
  scope?: 'turn' | 'session';
}

/** 一次 chat 请求体 */
export interface VicoRunRequest {
  threadId: string;
  runId: string;
  agentId?: string;
  /** 本轮输入消息（默认只发最后一条 user，历史由后端按 threadId 补全） */
  messages: AgentMessage[];
  config?: VicoRunConfig;
  /** 审批恢复决议；仅审批续跑时携带 */
  resume?: VicoApprovalResume[];
}

/** 一次 run 的句柄：线程 ID 在响应头到达时即确定，chunk 流可后续消费 */
export interface VicoRunHandle {
  /** 服务端下发的真实线程 ID（`x-thread-id`）；透传场景可能缺省 */
  threadId?: string;
  /** 本次 run 的 chunk 流（正常结束或被 abort 时迭代结束） */
  chunks: AsyncIterable<ChunkType>;
}

/**
 * `data-*` 帧的统一视图（`ChunkType` 里的 `DataChunkType` 去掉 type 前缀后的形态）。
 *
 * `name` 是帧类型去掉 `data-` 前缀的部分，例如 `data-notice` → `notice`。
 */
export interface VicoDataFrame {
  /** 原始帧类型，如 `data-notice` */
  type: string;
  /** 去掉前缀后的名称，如 `notice` */
  name: string;
  /** 结构化数据（由协议约定的 schema 描述，如 `NoticePayload`） */
  data: unknown;
  /** 帧标识（同一 id 的多帧可被宿主合并） */
  id?: string;
  /** true 表示只推流、不落库 */
  transient?: boolean;
}

/** 历史分页参数：以 turn 为分页单位，避免同一轮的多条 assistant 消息被切到两页 */
export interface LoadMessagesOptions {
  /** 本页最多包含多少个 turn（不传则全量） */
  turns?: number;
  /** 游标：只返回该 turn 之前的轮次（首屏不传） */
  beforeTurnId?: string;
}

/** 一页历史消息 */
export interface ThreadHistoryPage {
  messages: AgentMessage[];
  /** 是否还有更早的轮次；全量加载时为 false */
  hasMore: boolean;
  /** 下一页游标（本页最老 turn 的 id）；`hasMore` 为 false 时缺省 */
  nextCursor?: string;
}

/** 传输层：把「请求 → ChunkType 流」这一层抽象出来，换成 WS/测试桩都不影响上层 */
export interface VicoTransport {
  /**
   * 发起一次 run。请求被拒（非 2xx）时直接抛错，由上层展示。
   *
   * @param request - 请求体
   * @param options.signal - 中断信号（同时用于 fetch 与流读取）
   * @returns 线程 ID 与 chunk 流
   */
  run(request: VicoRunRequest, options: {signal: AbortSignal}): Promise<VicoRunHandle>;

  /**
   * 显式取消一次 run（前端「停止生成」）。
   *
   * 与 `signal` 的区别：连接断开不再代表取消，服务端只认这个显式请求；
   * 未实现时退化为仅断开本地连接（服务端会继续跑完）。
   */
  cancel?(runId: string): Promise<void> | void;

  /**
   * 读取线程历史消息（AgentMessage[]，含 id / turnId / usage）。
   *
   * 不传 `turns` 时返回全量；传了则按 turn 倒序分页，响应里带 `hasMore` / `nextCursor`。
   */
  loadMessages(threadId: string, options?: LoadMessagesOptions): Promise<ThreadHistoryPage>;
}

/** `useVicoRuntime` 选项 */
export interface VicoRuntimeOptions {
  transport: VicoTransport;
  /** 线程列表适配器（宿主注入） */
  threadList: RemoteThreadListAdapter;
  /** 受控线程 ID（URL 路由用）；undefined 表示新会话草稿 */
  threadId?: string;
  /** 固定 Agent（Agent 详情页测试区）；Chat 路由由宿主通过 modelContext 下发 */
  agentId?: string;
  /** 宿主扩展 adapters（history 与 chatModel 由包内提供） */
  adapters?: {
    dictation?: DictationAdapter;
    /** 覆盖默认的图片附件适配器（默认 {@link createImageAttachmentAdapter}） */
    attachments?: AttachmentAdapter;
  };
  /**
   * 覆盖默认的线程 ID 解析（默认：作用域 remoteId → `threadListItem.initialize()`）。
   * 宿主若已有 initialize 结果缓存，可注入自己的实现以省掉一次异步往返。
   */
  resolveThreadId?: () => Promise<string | undefined>;
  /** 活动线程的真实 ID 变化回调（新会话 initialize 完成 / 切换会话）；undefined 表示草稿态 */
  onThreadIdChange?: (threadId: string | undefined) => void;
  onError?: (error: Error) => void;
  /**
   * `data-*` 帧回调：服务端在 turn 执行过程中下发的结构化数据（当前用于系统通知）。
   *
   * 这些帧不进 assistant 消息 content，由宿主决定如何渲染（如独立于 turn 的提示条）。
   * 帧带 `transient: true` 时表示「只推流、不落库」，刷新后不会再出现。
   */
  onData?: (frame: VicoDataFrame, threadId: string) => void;
  /** 一次 run 开始回调（用于按 run 重置宿主侧的通知等瞬时状态） */
  onRunStart?: (threadId: string) => void;
  /** 单次 run 的 step 上限（审批续跑会新增 step，默认 50） */
  maxSteps?: number;
}

export type VicoRuntime = AssistantRuntime;
