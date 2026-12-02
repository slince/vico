/**
 * 定时任务执行器 — 把一条定时任务转换成一次真实的 Agent 会话。
 *
 * 复用 `executeAgentChat` 的链路（同一套 thread / checkpoint / 审批 / 流式产出），
 * 只是不把 ChunkType 流转发到网络，而是就地消费掉（`output.result()` 自身会驱动流）。
 */
import type { ModelMessage } from '@vico/model';
import type { ApprovalMode } from '@vico/tool';
import { executeAgentChat } from '../chat/chat.js';

/** 单次执行的最长时间，防止审批挂起之类的场景把调度器一直占住 */
const RUN_TIMEOUT_MS = 5 * 60 * 1000;

/** 执行一条定时任务所需的最小信息 */
export interface RunnableTask {
  id: string;
  user_id: string;
  agent_id: string;
  prompt: string;
  delivery_mode: string;
  target_thread_id: string | null;
  /** 审批策略（只写 readonly / full-access 两档） */
  approval_mode: string;
}

/** 单次执行结果 */
export interface RunOutcome {
  ok: boolean;
  /** 本次产出所在的会话 ID（新会话为服务端新建的 ID） */
  threadId: string | null;
  error: string | null;
  /** 实际耗时（毫秒） */
  durationMs: number;
}

/**
 * 执行一条定时任务。
 *
 * @param task - 任务快照（含提示词、Agent、投递方式）
 * @returns 执行结果；失败时 error 为可读原因，不抛异常
 */
export async function runScheduledTask(task: RunnableTask): Promise<RunOutcome> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RUN_TIMEOUT_MS);

  const messages: ModelMessage[] = [{ role: 'user', content: task.prompt }];
  // 新建会话：不传 threadId，由服务端建线程；投递到已有会话：复用目标线程
  const threadId = task.delivery_mode === 'existing-thread'
    ? task.target_thread_id ?? undefined
    : undefined;

  let createdThreadId: string | null = null;
  try {
    const { output, thread } = await executeAgentChat({
      agentId: task.agent_id,
      messages,
      threadId,
      userId: task.user_id,
      approvalMode: task.approval_mode as ApprovalMode,
      signal: controller.signal,
    });
    createdThreadId = thread.id;

    // 消费流以驱动 turn 产出；结果本身由 result() 收敛
    await output.result();

    if (controller.signal.aborted) {
      return {
        ok: false,
        threadId: createdThreadId,
        error: '任务执行超时（可能停在人工审批）',
        durationMs: Date.now() - startedAt,
      };
    }

    return { ok: true, threadId: createdThreadId, error: null, durationMs: Date.now() - startedAt };
  } catch (err) {
    return {
      ok: false,
      threadId: createdThreadId,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}
