/**
 * 历史映射：`AgentMessage[]`（后端持久化的原生 ModelMessage + id/turnId）→ assistant-ui `ThreadMessage[]`。
 *
 * 设计要点：
 * - **按 turn 合并**：后端一条 turn 会落多条 assistant 消息（每个模型 step 一条），而流式期一轮
 *   只有一条 assistant 消息（一次 run = 一条消息）。这里把同一 turn 的非 user 消息合并成一条
 *   assistant 消息，让「历史」与「流式」在 UI 上是同一个结构：一个 turn = user + 1 条 assistant。
 * - 合并后的 assistant 消息 id 为 `turn:<turnId>`（turnId 缺失时回退到组内首条消息 id），
 *   原始消息 id 记在 `metadata.custom.sourceMessageIds` 里便于追溯。
 * - assistant 的 tool-call 与 `role:'tool'` 消息里的 tool-result 按 toolCallId 合回同一个 part，
 *   所以历史里的工具卡片能显示结果，而不是一串孤立的 tool 气泡。
 * - 用量只保留**最后一个 step**（`metadata.custom.usage` + `metadata.steps`），与本应用
 *   「按最后一步展示 token」的口径一致。
 * - `system` 消息不进入渲染（服务端的过程通知走瞬时的 `data-notice` 通道，不落库）。
 */
import type {MessageStatus, ThreadAssistantMessagePart, ThreadMessage} from '@assistant-ui/react';
import type {AgentMessage} from '@vico/model';

/** 可变的工具部件中间态（映射过程中会被后续 tool 消息补结果） */
interface ToolPartDraft {
  type: 'tool-call';
  /** part id（合并后消息内唯一，渲染侧靠它区分正文/活动） */
  id?: string;
  toolCallId: string;
  toolName: string;
  argsText: string;
  args: Record<string, unknown>;
  result?: unknown;
  isError?: boolean;
  approval?: {id: string; prompt?: string; approved?: boolean; reason?: string};
}

type PartDraft = ThreadAssistantMessagePart | ToolPartDraft;

/** 一个 turn 的累积中间态 */
interface TurnDraft {
  /** 合并后 assistant 消息的 id */
  id: string;
  turnId?: string;
  /** 该 turn 的 user 消息（历史数据异常时可能多条） */
  userMessages: ThreadMessage[];
  /** 合并进这条 assistant 消息的原始消息 id */
  sourceMessageIds: string[];
  /** 合并后的 part 列表（按时间序） */
  parts: PartDraft[];
  /** part id 的序号自增器 */
  partCounter: number;
  /** 本 turn 收集到的审批请求，等 part 全部成形后统一挂载 */
  approvals: Array<{approvalId: string; toolCallId: string}>;
  /** 最后一个 step 的用量（前面的 step 用量丢弃） */
  lastUsage?: AgentMessage['usage'];
}

/**
 * 往 turn 里追加一个 part，并分配消息内唯一的 part id。
 *
 * assistant-ui 的 part 需要 id：渲染侧靠 `part.id` 判定「哪一段文本是正文」，
 * 如果 id 缺失（都是 undefined），所有文本 part 会被当成正文一起平铺出来。
 *
 * @param turn - 所属 turn
 * @param part - 待追加的部件
 */
function pushPart(turn: TurnDraft, part: PartDraft): void {
  const id = `${turn.id}:p${turn.partCounter}`;
  turn.partCounter += 1;
  (part as {id?: string}).id = id;
  turn.parts.push(part);
}

/** 判断是否为可编辑的工具部件草稿 */
function isToolDraft(part: PartDraft): part is ToolPartDraft {
  return part.type === 'tool-call';
}

/**
 * 解包 tool-result 的 output，得到 UI 上展示的结果与该调用是否失败。
 *
 * @param output - 原生 ToolResultOutput（text / json / error-* / execution-denied / content）
 * @returns result 值与 isError 标记
 */
function unwrapToolOutput(output: unknown): {result: unknown; isError: boolean} {
  const o = output as {type?: string; value?: unknown} | undefined;
  switch (o?.type) {
    case 'text':
      return {result: String(o.value ?? ''), isError: false};
    case 'json':
      return {result: o.value, isError: false};
    case 'error-text':
      return {result: String(o.value ?? ''), isError: true};
    case 'error-json':
      return {result: o.value, isError: true};
    case 'execution-denied':
      return {result: 'Tool execution denied', isError: true};
    case 'content':
      return {result: o.value, isError: false};
    default:
      return {result: o?.value ?? output, isError: false};
  }
}

/** 消息内容归一化为 parts 数组（纯字符串内容转为单条文本 part） */
function toParts(content: AgentMessage['content']): unknown[] {
  if (typeof content === 'string') return [{type: 'text', text: content}];
  return Array.isArray(content) ? content : [];
}

/** 消息级 metadata.custom：保留 turnId，供前端按 turn 定位 */
function customOf(message: AgentMessage): Record<string, unknown> {
  return message.turnId === undefined ? {} : {turnId: message.turnId};
}

/**
 * user 消息映射（不参与合并，保持原生 id：刷新前后仍是同一个标识）。
 *
 * @param message - 后端 user 消息
 * @param parts - 归一化后的内容 part
 * @returns assistant-ui user 消息
 */
function mapUserMessage(message: AgentMessage, parts: unknown[]): ThreadMessage {
  const content: Array<{type: 'text'; text: string} | {type: 'image'; image: string}> = [];
  for (const part of parts) {
    const p = part as {type?: string; text?: string; image?: unknown; data?: unknown; mediaType?: string};
    if (p.type === 'text') content.push({type: 'text', text: p.text ?? ''});
    else if (p.type === 'image' && typeof p.image === 'string') content.push({type: 'image', image: p.image});
    else if (p.type === 'image' && typeof p.data === 'string') {
      content.push({type: 'image', image: `data:${p.mediaType ?? 'image/png'};base64,${p.data}`});
    }
  }
  return {
    id: message.id,
    role: 'user',
    createdAt: new Date(),
    content,
    attachments: [],
    metadata: {custom: customOf(message)},
  } as unknown as ThreadMessage;
}

/**
 * 把一批 `AgentMessage` 映射为 assistant-ui 消息数组。
 *
 * 一条 turn 产出：若干 user 消息 + 一条合并后的 assistant 消息。
 *
 * @param messages - 历史接口返回的消息（按时间升序）
 * @returns 可直接交给 `ExportedMessageRepository.fromArray` 的消息数组
 */
export function agentMessagesToThreadMessages(messages: readonly AgentMessage[]): ThreadMessage[] {
  // 已落 tool-result 的调用：审批态不再还原（审批已通过或已被拒绝）
  const resolvedCallIds = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'tool') continue;
    for (const part of toParts(message.content)) {
      const p = part as {type?: string; toolCallId?: string};
      if (p.type === 'tool-result' && p.toolCallId) resolvedCallIds.add(p.toolCallId);
    }
  }

  const turns: TurnDraft[] = [];
  // toolCallId → 已产出的工具部件，供后续 tool 消息补结果（toolCallId 全局唯一）
  const toolParts = new Map<string, ToolPartDraft>();
  let current: TurnDraft | undefined;

  for (const message of messages) {
    // tool 消息只回填结果，不产出消息
    if (message.role === 'tool') {
      for (const part of toParts(message.content)) {
        const p = part as {type?: string; toolCallId?: string; output?: unknown};
        if (p.type !== 'tool-result' || !p.toolCallId) continue;
        const target = toolParts.get(p.toolCallId);
        if (!target) continue;
        const {result: value, isError} = unwrapToolOutput(p.output);
        target.result = value;
        if (isError) target.isError = true;
      }
      continue;
    }
    // system 消息不参与渲染
    if (message.role === 'system') continue;

    // turn 边界：以 turnId 为准；没有 turnId 的老数据退化为「遇到 user 就换组」
    const turnIdChanged =
      message.turnId !== undefined &&
      current?.turnId !== undefined &&
      current.turnId !== message.turnId;
    const userOpensTurn =
      message.turnId === undefined && message.role === 'user';
    let turn = current;
    if (turn === undefined || turnIdChanged || userOpensTurn) {
      turn = {
        id: message.turnId !== undefined ? `turn:${message.turnId}` : `turn:${message.id}`,
        turnId: message.turnId,
        userMessages: [],
        sourceMessageIds: [],
        parts: [],
        partCounter: 0,
        approvals: [],
      };
      turns.push(turn);
      current = turn;
    }

    const parts = toParts(message.content);

    if (message.role === 'user') {
      turn.userMessages.push(mapUserMessage(message, parts));
      continue;
    }

    // assistant：各 step 的 part 按顺序拼进同一条消息
    turn.sourceMessageIds.push(message.id);
    turn.lastUsage = message.usage;

    for (const part of parts) {
      const p = part as {
        type?: string;
        text?: string;
        toolCallId?: string;
        toolName?: string;
        input?: unknown;
        approvalId?: string;
        output?: unknown;
      };

      if (p.type === 'reasoning') {
        pushPart(turn, {type: 'reasoning', text: p.text ?? '', status: {type: 'complete'}});
        continue;
      }
      if (p.type === 'text') {
        pushPart(turn, {type: 'text', text: p.text ?? '', status: {type: 'complete'}});
        continue;
      }
      if (p.type === 'tool-call' && p.toolCallId) {
        const draft: ToolPartDraft = {
          type: 'tool-call',
          toolCallId: p.toolCallId,
          toolName: p.toolName ?? '',
          argsText: JSON.stringify(p.input ?? {}),
          args: (p.input ?? {}) as Record<string, unknown>,
        };
        pushPart(turn, draft);
        toolParts.set(p.toolCallId, draft);
        continue;
      }
      if (p.type === 'tool-result' && p.toolCallId) {
        const target = toolParts.get(p.toolCallId);
        if (target) {
          const {result: value, isError} = unwrapToolOutput(p.output);
          target.result = value;
          if (isError) target.isError = true;
        }
        continue;
      }
      if (p.type === 'tool-approval-request' && p.approvalId) {
        turn.approvals.push({
          approvalId: p.approvalId,
          toolCallId: p.toolCallId ?? p.approvalId,
        });
      }
    }
  }

  const result: ThreadMessage[] = [];
  for (const turn of turns) {
    result.push(...turn.userMessages);

    // 没有任何 assistant part 的 turn（例如只落了 user 就中断）不产出空消息
    if (turn.parts.length === 0) continue;

    // 审批态还原：结果已落库的调用不再挂待决议
    for (const request of turn.approvals) {
      if (resolvedCallIds.has(request.toolCallId)) continue;
      const target = toolParts.get(request.toolCallId);
      if (!target) continue;
      target.approval = {
        id: request.approvalId,
        prompt: `Approve tool "${target.toolName}"?`,
      };
    }

    const hasPendingApproval = turn.parts.some(
      (part) => isToolDraft(part) && part.approval !== undefined,
    );
    const status: MessageStatus = hasPendingApproval
      ? {type: 'requires-action', reason: 'tool-calls'}
      : {type: 'complete', reason: 'stop'};

    // 只用最后一个 step 的用量
    const usage = turn.lastUsage;
    result.push({
      id: turn.id,
      role: 'assistant',
      createdAt: new Date(),
      content: turn.parts as ThreadAssistantMessagePart[],
      status,
      metadata: {
        unstable_state: null,
        unstable_annotations: [],
        unstable_data: [],
        steps: usage
          ? [{usage: {inputTokens: usage.inputTokens.total ?? 0, outputTokens: usage.outputTokens.total ?? 0}}]
          : [],
        custom: {
          ...(turn.turnId !== undefined && {turnId: turn.turnId}),
          ...(usage !== undefined && {usage}),
          sourceMessageIds: turn.sourceMessageIds,
        },
      },
    } as unknown as ThreadMessage);
  }

  return result;
}
