// @vico/compaction — 上下文压缩的类型与端口定义
import type {Thread, ThreadStore, Turn} from '@vico/thread';
import type {AgentMessage, ModelClient, ModelConfig} from '@vico/model';
import type {CompactionSettings} from './compaction-config.js';

/**
 * 压缩时保留多少尾部上下文（只描述「保留多少」，不描述「为什么压」——后者由调用方决定通知文案）：
 * - `ratio`：按模型窗口比例保留尾部，是唯一受阈值约束的策略
 * - `none`：不保留尾部（清空式，模型的超限兜底用）
 * - `last-turn`：只保留最近 1 个完结 turn（手动压缩用，与窗口配置无关）
 */
export type RetainPolicy = 'ratio' | 'none' | 'last-turn';

/** 手动压缩失败分类（仅列出实际会抛出的 code） */
export type ManualCompactionErrorCode = 'busy' | 'summary' | 'no-final-turn';

/** 压缩结果 */
export interface CompactionResult {
  summaryMessageId: string;
  /** 新摘要消息（模型格式 role='user'、turnId=summary 挂载 turn），供调用方重建内存消息链 */
  summary: AgentMessage;
  archivedTurnIds: string[];
  /** 本次压缩移除的 token 数（被归档 head 的估算量） */
  removedTokens: number;
  /** 压缩后的上下文 token 估算（新摘要 + 保留尾部），供前端展示「剩多少」 */
  remainingTokens: number;
  /** 模型上下文窗口上限（未配置 modelConfig.contextWindow 时缺省） */
  limitTokens?: number;
}

/**
 * 压缩所需的最小 turn 上下文。LoopAgent 的 TurnContext 结构上满足该接口，
 * 从而避免 @vico/compaction 反向依赖 @vico/agent 造成循环依赖。
 */
export interface CompactionContext {
  /** 本轮内存消息链（候选由完结态 turn 过滤决定，当前 turn 消息也可参与） */
  messages: AgentMessage[];
  session: { thread: Thread; turn: Turn };
  modelClient: ModelClient;
  signal: AbortSignal;
}

/**
 * 自动压缩的运行选项。
 */
export interface CompactionRunOptions {
  /**
   * 确定要压缩（自动开关打开、越过阈值、存在可归档区间）时的回调，
   * 在摘要请求发出之前触发；不需要压缩时不会调用。
   */
  onStart?: () => void;
}

/** 上下文压缩端口（对齐 deepseek CompactionEngine） */
export interface ContextCompactor {
  /**
   * 巡检式压缩：`retain === 'ratio'` 时先判阈值（未越阈值直接返回 null），
   * 其余策略不判阈值、只需要存在可归档区间。
   */
  compactIfNeeded(
    context: CompactionContext,
    retain: RetainPolicy,
    options?: CompactionRunOptions,
  ): Promise<CompactionResult | null>;
  /**
   * 主动压缩（手动）：候选消息由调用方传入，summary 挂到线程最新完结态 turn。
   * 无完结态 turn 时抛 ManualCompactionError('no-final-turn')。
   */
  compactNow(thread: Thread, messages: AgentMessage[], modelClient: ModelClient, signal: AbortSignal): Promise<CompactionResult | null>;
}

/** ModelContextCompactor 构造选项 */
export interface ModelContextCompactorOptions {
  thread: ThreadStore;
  /** agent 原始模型配置（contextWindow + 独立摘要模型解析） */
  modelConfig?: ModelConfig;
  /** agent 输出上限（reservedCompletionTokens） */
  maxTokens?: number;
  settings?: Partial<CompactionSettings>;
}
