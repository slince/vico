/**
 * Chat 执行引擎 — 纯 Vico 写法：getAgent 拿到实例，解析/创建 thread 后 stream 执行。
 */
import type {Agent, TurnOutput} from '@vico/agent';
import type {ApprovalMode} from '@vico/tool';
import type {ModelMessage, ReasoningEffort} from '@vico/model';
import type {Thread, ThreadMetadata} from '@vico/thread';
import {getMessageText, pickPrimaryUserMessage} from '@vico/model';
import {EXECUTION_ENV_METADATA_KEY} from '@vico/utils';
import {getAgent} from '../agent/get-agent.js';

export interface ExecuteChatParams {
  agentId: string;
  /** 本轮输入消息（原生 ModelMessage；审批响应随 tool-approval-response part 下传） */
  messages: ModelMessage[];
  /** 客户端传入的真实线程 ID；为空时新建线程 */
  threadId?: string;
  /** 客户端下发的 run 标识，透传给 agent（盖到 chunk 信封，供前端关联） */
  runId?: string;
  userId?: string;
  /** 客户端模型选择器下发的模型名，覆盖 agent 默认模型（provider/apiKey/baseUrl 复用） */
  model?: string;
  /** 客户端下发的推理力度，覆盖 agent 默认 reasoning */
  reasoning?: ReasoningEffort;
  /** 客户端下发的审批政策模式，覆盖 agent 默认审批策略 */
  approvalMode?: ApprovalMode;
  /** 客户端选择的工作区路径；新会话写入 thread.metadata，复用会话时若与已存工作区不符则回写 */
  workspace?: string;
  /**
   * 客户端选择的执行环境 id（`null` 表示本机）。
   *
   * 与 `workspace` 同构：新会话写进 `thread.metadata.executionEnvId`，复用会话时按当前
   * 传参回写。工具执行层只认 metadata，因此「本轮从哪台机器执行」必须落到会话上，
   * 否则下一轮没带这个参数就会悄悄回到本机。
   */
  executionEnvId?: string | null;
  /** 请求生命周期中断信号（客户端断开），透传给 agent 聚合，自动终止 LLM 调用 */
  signal?: AbortSignal;
}

/** executeAgentChat 返回结果：流输出 + 解析后的线程（新建时含服务端生成的 ID） */
export interface ExecuteChatResult {
  output: TurnOutput;
  thread: Thread;
}

/** 会话标题最大长度（超出截断） */
const TITLE_MAX_LENGTH = 30;

/**
 * 从本轮输入消息提取会话标题（拼接文本，超长截断），空则返回 undefined。
 *
 * @param messages - 本轮输入消息组
 * @returns 标题文本，无文本时为 undefined
 */
function deriveTitle(messages: ModelMessage[]): string | undefined {
  if (messages.length === 0) return undefined;
  const text = getMessageText(pickPrimaryUserMessage(messages) ?? messages[0]!).trim();
  if (!text) return undefined;
  return text.length > TITLE_MAX_LENGTH ? `${text.slice(0, TITLE_MAX_LENGTH)}…` : text;
}

/**
 * 解析会话线程：有真实 threadId 则查库复用，查不到或跨用户直接报错；未传则新建。
 *
 * @param agent - 已解析的 Agent 实例
 * @param threadId - 客户端传入的线程 ID（可能为空）
 * @param userId - 当前用户 ID，用于校验线程归属
 * @param messages - 本轮输入消息组（用于标题派生）
 * @param workspace - 客户端选择的工作区（新建线程时写入；复用线程时若与已存工作区不符则回写）
 * @returns 待执行的 Thread
 * @throws 传了 threadId 但查不到或归属他人时抛出
 */
async function resolveThread(
  agent: Agent,
  threadId: string | undefined,
  userId: string | undefined,
  messages: ModelMessage[],
  workspace?: string,
  executionEnvId?: string | null,
): Promise<Thread> {
  if (threadId) {
    const existing = await agent.thread.getThread(threadId);
    // 传了线程 ID 就必须命中且归属当前用户，否则直接报错，绝不静默新建
    if (!existing || (existing.userId && existing.userId !== userId)) {
      throw new Error(`Thread not found: ${threadId}`);
    }
    // 线程由前端提交前预先创建，标题为默认值；此处用首条消息补全标题
    const title = deriveTitle(messages);
    const needsTitle = !!title && (!existing.title || existing.title === 'New thread');
    // 工作区与当前传参不符时，按当前传参回写 thread.metadata.workspace
    const needsWorkspace = !!workspace && existing.metadata?.workspace !== workspace;
    // 执行环境同理：只有显式传了才回写，不传表示「沿用会话已记录的环境」
    const storedEnvId =
      typeof existing.metadata?.[EXECUTION_ENV_METADATA_KEY] === 'string'
        ? (existing.metadata[EXECUTION_ENV_METADATA_KEY] as string)
        : undefined;
    const nextEnvId = executionEnvId === undefined ? storedEnvId : (executionEnvId ?? undefined);
    const needsEnv = executionEnvId !== undefined && nextEnvId !== storedEnvId;

    let nextMetadata: ThreadMetadata | undefined = needsWorkspace ? { ...existing.metadata, workspace } : undefined;
    if (needsEnv) {
      const merged = { ...(nextMetadata ?? existing.metadata) };
      if (nextEnvId) merged[EXECUTION_ENV_METADATA_KEY] = nextEnvId;
      else delete merged[EXECUTION_ENV_METADATA_KEY];
      nextMetadata = merged;
    }

    if (needsTitle || needsWorkspace || needsEnv) {
      const patch: Partial<Pick<Thread, 'title' | 'metadata'>> = {};
      if (needsTitle) patch.title = title;
      if (nextMetadata) patch.metadata = nextMetadata;
      await agent.thread.updateThread(existing.id, patch);
    }
    if (needsTitle) existing.title = title;
    if (nextMetadata) existing.metadata = nextMetadata;
    return existing;
  }
  // 仅未传线程 ID 时才新建
  return agent.createThread({
    userId,
    title: deriveTitle(messages),
    workspace,
    ...(executionEnvId ? { metadata: { [EXECUTION_ENV_METADATA_KEY]: executionEnvId } } : {}),
  });
}

/** 执行 Agent 对话 — 通过 agent.stream，自动处理新对话和暂停恢复 */
export async function executeAgentChat(
  params: ExecuteChatParams,
): Promise<ExecuteChatResult> {
  const {
    agentId, messages, threadId, runId, userId, model, reasoning, approvalMode,
    workspace, executionEnvId, signal,
  } = params;

  const agent = await getAgent(agentId);
  const thread = await resolveThread(agent, threadId, userId, messages, workspace, executionEnvId);

  const output = await agent.stream(messages, {
    thread, model, reasoning,
    approvalMode, signal, runId
  });

  return { output, thread };
}
