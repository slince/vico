// @vico/stream - 引擎输出流协议（Chunk）。
//
// 设计目标：彻底摆脱 ai 包的 TextStreamPart / UIMessage，用自有的「信封 + 判别联合」
// 报文协议（借鉴 mastra 的 ChunkType）作为引擎对外唯一输出契约：
//   { type, runId, payload }
// - `type` 为字面量判别字段；
// - `runId` 为本条 chunk 所属的 run（一次 stream() 调用）标识，供多 run / 恢复场景关联；
// - `payload` 的内容与 `type` 强绑定（各 type 有独立的 payload 接口）。
//
// 分层约定（与旧 TextStreamPart 时代一致）：
//   ModelClient 输出 provider 层协议（ModelStreamPart，@vico/model 别名，保留 @ai-sdk/provider）；
//   LoopAgent 将其转换为引擎层协议（Chunk）后对外输出；
//   UI 层（服务端路由）再转换为 UIMessageChunk（过渡）或 ag-ui 事件（目标态）。
import type {ModelMessage, ModelProviderMetadata} from '@vico/model';
import type {UsageMetrics} from '@vico/types';

/** JSON 值（可安全 JSON.stringify，供 SSE 序列化） */
export type JSONValue = null | string | number | boolean | JSONObject | JSONValue[];
export type JSONObject = { [key: string]: JSONValue };

/** provider 元数据别名（@ai-sdk/provider 的 SharedV4ProviderMetadata，跨包统一入口） */
export type ProviderMetadata = ModelProviderMetadata;

// ─────────────────────────────────────────────────────────────────────────────
// 公共信封
// ─────────────────────────────────────────────────────────────────────────────

/** 工具调用 payload 公共形态（tool-call / tool-approval-request / tool-approval-response 复用） */
export interface ToolCallPayload {
  /** 工具调用 ID（provider 生成，贯穿调用与结果配对） */
  toolCallId: string;
  /** 工具名 */
  toolName: string;
  /** 工具入参（JSON 对象） */
  input: unknown;
  /** 是否由 provider 端执行 */
  providerExecuted?: boolean;
  /** input JSON 解析失败等无效调用标记 */
  invalid?: boolean;
  /** 无效调用的原始错误（序列化为 string） */
  error?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// 各 type 对应的 payload
// ─────────────────────────────────────────────────────────────────────────────

/** 流开始（生命周期信号，并携带本次 run 所属 turn 的 id） */
export interface StartPayload {
  /** 本次 run 所属 turn 的 id（一个 turn = 一次用户→助手往返，供前端按 turn 聚合展示） */
  turnId: string;
}

/** 文本块开始 */
export interface TextStartPayload {
  id: string;
  providerMetadata?: ProviderMetadata;
}

/** 文本增量 */
export interface TextDeltaPayload {
  id: string;
  text: string;
  providerMetadata?: ProviderMetadata;
}

/** 文本块结束 */
export interface TextEndPayload {
  id: string;
  providerMetadata?: ProviderMetadata;
}

/** 推理块开始 */
export interface ReasoningStartPayload {
  id: string;
  providerMetadata?: ProviderMetadata;
}

/** 推理增量 */
export interface ReasoningDeltaPayload {
  id: string;
  text: string;
  providerMetadata?: ProviderMetadata;
}

/** 推理块结束 */
export interface ReasoningEndPayload {
  id: string;
  providerMetadata?: ProviderMetadata;
}

/** 工具输入流式开始 */
export interface ToolInputStartPayload {
  toolCallId: string;
  toolName: string;
  providerExecuted?: boolean;
  providerMetadata?: ProviderMetadata;
}

/** 工具输入流式增量 */
export interface ToolInputDeltaPayload {
  toolCallId: string;
  delta: string;
  providerMetadata?: ProviderMetadata;
}

/** 工具输入流式结束 */
export interface ToolInputEndPayload {
  toolCallId: string;
  providerMetadata?: ProviderMetadata;
}

/** 工具执行结果（成功） */
export interface ToolResultPayload {
  toolCallId: string;
  toolName: string;
  /** 对应工具调用的入参（tool-result/tool-error part 要求携带） */
  input?: unknown;
  /** 工具输出（JSON 安全） */
  output: unknown;
  providerExecuted?: boolean;
  /** provider 端初步结果标记 */
  preliminary?: boolean;
  providerMetadata?: ProviderMetadata;
}

/** 工具执行错误 */
export interface ToolErrorPayload {
  toolCallId: string;
  toolName: string;
  input?: unknown;
  /** 错误信息（序列化为 string） */
  error: string;
  providerExecuted?: boolean;
  providerMetadata?: ProviderMetadata;
}

/** 工具输出被拒绝（策略 / 审批拒绝） */
export interface ToolOutputDeniedPayload {
  toolCallId: string;
  toolName: string;
}

/** 审批请求（approvalId 复用 toolCallId，客户端审批响应可直接映射） */
export interface ToolApprovalRequestPayload {
  approvalId: string;
  toolCall: ToolCallPayload;
}

/** 审批决策结果（恢复执行时回放决策） */
export interface ToolApprovalResponsePayload {
  approvalId: string;
  toolCall: ToolCallPayload;
  approved: boolean;
  reason?: string;
  scope?: 'turn' | 'session';
}

/** 生成文件（data 为 base64 / URL 字符串，按 `https?://` 前缀识别外链） */
export interface FilePayload {
  data: string;
  mediaType: string;
  providerMetadata?: ProviderMetadata;
}

/** 引用来源 */
export type SourcePayload =
  | { sourceType: 'url'; id: string; url: string; title?: string; providerMetadata?: ProviderMetadata }
  | { sourceType: 'document'; id: string; mediaType: string; title: string; filename?: string; providerMetadata?: ProviderMetadata };

/** 自定义 provider 内容（透传） */
export interface CustomPayload {
  kind: string;
  providerMetadata?: ProviderMetadata;
}

/** 原始 provider 事件（透传） */
export interface RawPayload {
  raw: unknown;
}

/** step 开始（携带本步序号，供前端 STEP_STARTED 的 stepName 使用） */
export interface StartStepPayload {
  /** 本 step 序号（引擎 stepIndex，0 起始，跨暂停/恢复连续） */
  stepIndex: number;
}

/** step 完成原因：end 正常完成 / pause 暂停等待审批 / error 出错 */
export type StepFinishReason = 'end' | 'pause' | 'error';

/** step 结束（携带本步序号、完成原因与本步模型调用累计用量） */
export interface FinishStepPayload {
  /** 本 step 序号（与对应 start-step 配对） */
  stepIndex: number;
  /** 本 step 的完成原因（正常完成 / 暂停等待审批 / 出错） */
  reason: StepFinishReason;
  /** 本 step 的模型调用累计用量 */
  usage: UsageMetrics;
}

/** 扁平化语言模型用量（finish 终态的 totalUsage，供 UI 兼容展示） */
export interface TotalUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

/** turn 终态 finish */
export interface FinishPayload {
  finishReason: string;
  rawFinishReason?: string;
  totalUsage: TotalUsage;
  /** 完整 UsageMetrics（路由层挂到消息 metadata，供前端展示明细） */
  usage: UsageMetrics;
}

/** 错误 */
export interface ErrorPayload {
  error: string;
}

/** 中止（无负载，仅作生命周期信号） */
export interface AbortPayload {}

// ─────────────────────────────────────────────────────────────────────────────
// 引擎层输出协议（平替 TextStreamPart<TToolSet>，去掉 TOOLS 泛型，改为 JSON 安全）
// ─────────────────────────────────────────────────────────────────────────────

/** 公共信封：所有 payload chunk 携带的 run 标识 */
export interface BaseChunkType {
  runId: string;
}

/** 自定义数据通道（无 runId/payload，透传任意结构化数据给前端） */
export type DataChunkType = {
  type: `data-${string}`;
  data: unknown;
  id?: string;
  /** true 时仅流给客户端、不持久化到存储 */
  transient?: boolean;
};

export type ChunkType =
  | (BaseChunkType & { type: 'start'; payload: StartPayload })
  | (BaseChunkType & { type: 'text-start'; payload: TextStartPayload })
  | (BaseChunkType & { type: 'text-delta'; payload: TextDeltaPayload })
  | (BaseChunkType & { type: 'text-end'; payload: TextEndPayload })
  | (BaseChunkType & { type: 'reasoning-start'; payload: ReasoningStartPayload })
  | (BaseChunkType & { type: 'reasoning-delta'; payload: ReasoningDeltaPayload })
  | (BaseChunkType & { type: 'reasoning-end'; payload: ReasoningEndPayload })
  | (BaseChunkType & { type: 'tool-input-start'; payload: ToolInputStartPayload })
  | (BaseChunkType & { type: 'tool-input-delta'; payload: ToolInputDeltaPayload })
  | (BaseChunkType & { type: 'tool-input-end'; payload: ToolInputEndPayload })
  | (BaseChunkType & { type: 'tool-call'; payload: ToolCallPayload })
  | (BaseChunkType & { type: 'tool-result'; payload: ToolResultPayload })
  | (BaseChunkType & { type: 'tool-error'; payload: ToolErrorPayload })
  | (BaseChunkType & { type: 'tool-output-denied'; payload: ToolOutputDeniedPayload })
  | (BaseChunkType & { type: 'tool-approval-request'; payload: ToolApprovalRequestPayload })
  | (BaseChunkType & { type: 'tool-approval-response'; payload: ToolApprovalResponsePayload })
  | (BaseChunkType & { type: 'file'; payload: FilePayload })
  | (BaseChunkType & { type: 'reasoning-file'; payload: FilePayload })
  | (BaseChunkType & { type: 'source'; payload: SourcePayload })
  | (BaseChunkType & { type: 'custom'; payload: CustomPayload })
  | (BaseChunkType & { type: 'raw'; payload: RawPayload })
  | (BaseChunkType & { type: 'start-step'; payload: StartStepPayload })
  | (BaseChunkType & { type: 'finish-step'; payload: FinishStepPayload })
  | (BaseChunkType & { type: 'finish'; payload: FinishPayload })
  | (BaseChunkType & { type: 'error'; payload: ErrorPayload })
  | (BaseChunkType & { type: 'abort'; payload: AbortPayload })
  | DataChunkType;

/** Chunk 类型字面量联合 */
export type ChunkKind = ChunkType['type'];

/** 未携带 runId 的 payload chunk 草稿（part 构造函数的返回形态，由 run 边界统一盖章 runId） */
export type ChunkDraft = Omit<Exclude<ChunkType, DataChunkType>, 'runId'>;

/**
 * 给 payload chunk 草稿盖章 runId，产出完整 ChunkType。
 *
 * @param runId - 本次 stream() 调用的 run 标识
 * @param draft - payload chunk 草稿（{ type, payload }）
 * @returns 完整 ChunkType（DataChunkType 不经过本函数）
 */
export function stampRunId(runId: string, draft: ChunkDraft): ChunkType {
  return { ...draft, runId } as ChunkType;
}

// ─────────────────────────────────────────────────────────────────────────────
// 系统通知（data-notice）
//
// 走 `data-*` 通用通道：服务端在 turn 执行过程中的「规则性通知」用这一帧下发给前端，
// 例如上下文压缩开始 / 完成（附带节省的 token）。约定：
// - 不进 assistant 消息的 content，由前端作为独立于 turn 的系统提示渲染；
// - 只推流不落库（`transient: true`），刷新后不再出现，避免污染模型上下文与历史；
// - 同一件事的「开始 → 完成」用同一个 `id` 关联，前端据此合并成一条提示。
// ─────────────────────────────────────────────────────────────────────────────

/** 通知级别（前端据此配色；缺省按 info 处理） */
export type NoticeLevel = 'info' | 'success' | 'warn' | 'error';

/** 通知所处阶段：start 进行中，done 完成，error 失败 */
export type NoticePhase = 'start' | 'done' | 'error';

/** 一条系统通知的数据载荷（`data-notice` 帧的 `data`） */
export interface NoticePayload {
  /** 同一件事的关联标识（start / done 合并成一条提示）；缺省时前端按每次事件独立展示 */
  id?: string;
  /** 通知种类，如 `context-compaction`、`rate-limit`、`connection`，前端可按种类定制文案/图标 */
  kind: string;
  level?: NoticeLevel;
  phase?: NoticePhase;
  /** 主文案（服务端可直接给中文；为空时前端按 kind 兜底） */
  title: string;
  /** 补充说明 */
  detail?: string;
  /** 关键指标，如 `{ removedTokens: 1234 }`，前端按 key 渲染成短标签 */
  metrics?: Record<string, number | string>;
}

/** 系统通知帧（`data-*` 通道中 name 为 `notice` 的一类） */
export interface NoticeChunkType {
  type: 'data-notice';
  data: NoticePayload;
  /** 仅流给客户端，不持久化（当前通知一律为 true） */
  transient?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// Agent 输入消息类型（保留 ModelMessage，废弃 UIMessage）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Agent.stream / invoke 接受的消息类型：
 * - `string` — 纯文本，转为单条 user 消息
 * - `ModelMessage[]` — 原生模型消息组，原样作为本轮输入（调用方全权控制，如 few-shot、预置上下文）
 */
export type UserMessage = string | ModelMessage[];
