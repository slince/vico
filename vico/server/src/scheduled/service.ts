/**
 * 定时任务服务层 — CRUD 之外的所有业务规则都收敛在这里：
 * 运行时机 → cron、cron → 下次运行时间、落库、触发执行、暂停/恢复。
 *
 * API 层只负责鉴权与参数校验，调度器只负责「到点捞人」，两者共用本模块。
 */
import { and, desc, eq, lte } from 'drizzle-orm';
import { getDb } from '../db/db.js';
import { scheduled_task_runs, scheduled_tasks, thread_titles } from '../db/schema.js';
import { nextCronRun, type ScheduleConfig, type ScheduleType } from './cron.js';
import { runScheduledTask } from './runner.js';

/** 任务状态 */
export type TaskStatus = 'active' | 'paused';

/** 投递方式 */
export type DeliveryMode = 'new-thread' | 'existing-thread';

/** 审批策略：无人值守只允许这两档，其它档会停下来等人批 */
export type ApprovalMode = 'readonly' | 'full-access';

/** 落库后的一行定时任务 */
export type ScheduledTaskRow = typeof scheduled_tasks.$inferSelect;

/** 结果回调：写入一条结构化日志（无 logger 依赖，便于单测注入） */
export type LogFn = (payload: Record<string, unknown>, message: string) => void;

/**
 * 计算任务的下次运行时间。
 *
 * @param cron - 五段 cron
 * @param timezone - 执行时区
 * @param from - 起始时刻
 * @returns 毫秒时间戳；无解时返回 null
 */
export function computeNextRunAt(cron: string, timezone: string, from = new Date()): number | null {
  const next = nextCronRun(cron, from, timezone);
  return next ? next.getTime() : null;
}

/** 把 DB 行的 schedule_config（JSON 文本）安全解析成对象 */
export function parseScheduleConfig(raw: string): ScheduleConfig {
  try {
    const parsed = JSON.parse(raw) as ScheduleConfig;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * 查询某用户的任务列表，附带 Agent 名称，按创建时间倒序。
 *
 * @param userId - 当前用户
 * @returns 任务行数组
 */
export async function listTasks(userId: string): Promise<ScheduledTaskRow[]> {
  const db = getDb();
  return db
    .select()
    .from(scheduled_tasks)
    .where(eq(scheduled_tasks.user_id, userId))
    .orderBy(scheduled_tasks.created_at);
}

/**
 * 按 ID + 用户读取任务。
 *
 * @param userId - 当前用户
 * @param id - 任务 ID
 * @returns 任务行；不存在或不属于该用户时返回 null
 */
export async function getTask(userId: string, id: string): Promise<ScheduledTaskRow | null> {
  const db = getDb();
  const rows = await db
    .select()
    .from(scheduled_tasks)
    .where(and(eq(scheduled_tasks.id, id), eq(scheduled_tasks.user_id, userId)))
    .limit(1);
  return rows[0] ?? null;
}

/** 创建任务所需字段（已通过 API 层校验） */
export interface CreateTaskInput {
  userId: string;
  name: string;
  prompt: string;
  agentId: string;
  scheduleType: ScheduleType;
  scheduleConfig: ScheduleConfig;
  cron: string;
  timezone: string;
  deliveryMode: DeliveryMode;
  targetThreadId: string | null;
  /** 审批策略：readonly | full-access */
  approvalMode: ApprovalMode;
  /** 是否立即启用；暂停态创建时传 false */
  enabled: boolean;
}

/**
 * 创建定时任务并计算首次运行时间。
 *
 * @param input - 已校验的创建参数
 * @returns 新建的任务行
 */
export async function createTask(input: CreateTaskInput): Promise<ScheduledTaskRow> {
  const db = getDb();
  const now = Date.now();
  const id = crypto.randomUUID();
  const nextRunAt = input.enabled ? computeNextRunAt(input.cron, input.timezone) : null;

  await db.insert(scheduled_tasks).values({
    id,
    user_id: input.userId,
    name: input.name,
    prompt: input.prompt,
    agent_id: input.agentId,
    schedule_type: input.scheduleType,
    schedule_config: JSON.stringify(input.scheduleConfig),
    cron_expression: input.cron,
    timezone: input.timezone,
    delivery_mode: input.deliveryMode,
    target_thread_id: input.targetThreadId,
    approval_mode: input.approvalMode,
    status: input.enabled ? 'active' : 'paused',
    next_run_at: nextRunAt,
    run_count: 0,
    created_at: now,
    updated_at: now,
  });

  const created = await db.select().from(scheduled_tasks).where(eq(scheduled_tasks.id, id)).limit(1);
  return created[0]!;
}

/** 更新任务所需字段（全部可选，undefined 表示不改） */
export interface UpdateTaskInput {
  name?: string;
  prompt?: string;
  agentId?: string;
  scheduleType?: ScheduleType;
  scheduleConfig?: ScheduleConfig;
  cron?: string;
  timezone?: string;
  deliveryMode?: DeliveryMode;
  targetThreadId?: string | null;
  approvalMode?: ApprovalMode;
}

/**
 * 更新任务；运行时机或启用状态变化时同步重算下次运行时间。
 *
 * @param userId - 当前用户
 * @param id - 任务 ID
 * @param input - 待更新字段
 * @returns 更新后的任务行；任务不存在时返回 null
 */
export async function updateTask(
  userId: string,
  id: string,
  input: UpdateTaskInput,
): Promise<ScheduledTaskRow | null> {
  const existing = await getTask(userId, id);
  if (!existing) return null;

  const db = getDb();
  const patch: Partial<typeof scheduled_tasks.$inferInsert> = { updated_at: Date.now() };

  if (input.name !== undefined) patch.name = input.name;
  if (input.prompt !== undefined) patch.prompt = input.prompt;
  if (input.agentId !== undefined) patch.agent_id = input.agentId;
  if (input.deliveryMode !== undefined) patch.delivery_mode = input.deliveryMode;
  if (input.targetThreadId !== undefined) patch.target_thread_id = input.targetThreadId;
  if (input.approvalMode !== undefined) patch.approval_mode = input.approvalMode;

  const scheduleChanged = input.cron !== undefined;
  if (input.scheduleType !== undefined) patch.schedule_type = input.scheduleType;
  if (input.scheduleConfig !== undefined) patch.schedule_config = JSON.stringify(input.scheduleConfig);
  if (input.timezone !== undefined) patch.timezone = input.timezone;
  if (input.cron !== undefined) patch.cron_expression = input.cron;

  if (scheduleChanged) {
    const cron = input.cron!;
    const timezone = input.timezone ?? existing.timezone;
    // 暂停态不排期，恢复时再算
    patch.next_run_at = existing.status === 'active' ? computeNextRunAt(cron, timezone) : null;
  }

  await db.update(scheduled_tasks).set(patch).where(eq(scheduled_tasks.id, id));
  return getTask(userId, id);
}

/**
 * 暂停任务 — 清空下次运行时间，调度器不再捞取。
 *
 * @param userId - 当前用户
 * @param id - 任务 ID
 * @returns 更新后的任务行；不存在时返回 null
 */
export async function pauseTask(userId: string, id: string): Promise<ScheduledTaskRow | null> {
  const existing = await getTask(userId, id);
  if (!existing) return null;
  const db = getDb();
  await db
    .update(scheduled_tasks)
    .set({ status: 'paused', next_run_at: null, updated_at: Date.now() })
    .where(eq(scheduled_tasks.id, id));
  return getTask(userId, id);
}

/**
 * 恢复任务 — 从当前时刻重新排下一次运行时间（不会补跑暂停期间的积压）。
 *
 * @param userId - 当前用户
 * @param id - 任务 ID
 * @returns 更新后的任务行；不存在时返回 null
 */
export async function resumeTask(userId: string, id: string): Promise<ScheduledTaskRow | null> {
  const existing = await getTask(userId, id);
  if (!existing) return null;
  const db = getDb();
  await db
    .update(scheduled_tasks)
    .set({
      status: 'active',
      next_run_at: computeNextRunAt(existing.cron_expression, existing.timezone),
      updated_at: Date.now(),
    })
    .where(eq(scheduled_tasks.id, id));
  return getTask(userId, id);
}

/**
 * 删除任务。
 *
 * @param userId - 当前用户
 * @param id - 任务 ID
 * @returns 是否删除成功（不存在或不属于该用户时为 false）
 */
export async function deleteTask(userId: string, id: string): Promise<boolean> {
  const existing = await getTask(userId, id);
  if (!existing) return false;
  const db = getDb();
  await db.delete(scheduled_tasks).where(eq(scheduled_tasks.id, id));
  return true;
}

/** 触发来源：定时到点 or 手动立即运行 */
export type TaskTrigger = 'schedule' | 'manual';

/**
 * 一条执行记录（已拼上产出会话标题）。
 *
 * 会话可能已被删除，此时 `threadTitle` 为 null —— 前端显示占位而不是断链。
 */
export interface TaskRunItem {
  id: string;
  threadId: string | null;
  threadTitle: string | null;
  /** 会话已被删除（threadId 有值但 join 不到行），前端不做跳转 */
  threadMissing: boolean;
  status: 'success' | 'error';
  error: string | null;
  trigger: TaskTrigger;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
}

/**
 * 查询某个任务最近的执行记录，按开始时间倒序。
 *
 * @param userId - 当前用户（越权防护，与任务本身同样按用户隔离）
 * @param taskId - 任务 ID
 * @param limit - 最多返回条数
 * @returns 执行记录列表
 */
export async function listTaskRuns(
  userId: string,
  taskId: string,
  limit = 10,
): Promise<TaskRunItem[]> {
  const db = getDb();
  const rows = await db
    .select({
      id: scheduled_task_runs.id,
      threadId: scheduled_task_runs.thread_id,
      threadTitle: thread_titles.title,
      existingThreadId: thread_titles.id,
      status: scheduled_task_runs.status,
      error: scheduled_task_runs.error,
      trigger: scheduled_task_runs.trigger,
      startedAt: scheduled_task_runs.started_at,
      finishedAt: scheduled_task_runs.finished_at,
      durationMs: scheduled_task_runs.duration_ms,
    })
    .from(scheduled_task_runs)
    .leftJoin(thread_titles, eq(scheduled_task_runs.thread_id, thread_titles.id))
    .where(
      and(
        eq(scheduled_task_runs.user_id, userId),
        eq(scheduled_task_runs.task_id, taskId),
      ),
    )
    .orderBy(desc(scheduled_task_runs.started_at))
    .limit(limit);

  return rows.map((row) => ({
    id: row.id,
    threadId: row.threadId,
    threadTitle: row.threadTitle,
    threadMissing: Boolean(row.threadId) && !row.existingThreadId,
    status: row.status as 'success' | 'error',
    error: row.error,
    trigger: row.trigger as TaskTrigger,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    durationMs: row.durationMs,
  }));
}

/**
 * 执行一条任务并把结果写回（最后一次运行时间、状态、产出会话）。
 *
 * 「立即运行」不改变排期：只有后台到点触发才会顺手推进 next_run_at。
 *
 * @param task - 任务行
 * @param options - advanceSchedule 为 true 时先推进下次运行时间（避免重复触发）
 * @param options.trigger - 触发来源，落进执行记录
 * @param options.log - 日志回调
 * @returns 执行结果
 */
export async function executeTask(
  task: ScheduledTaskRow,
  options: { advanceSchedule: boolean; trigger: TaskTrigger; log?: LogFn },
) {
  const db = getDb();
  const now = Date.now();

  if (options.advanceSchedule) {
    const nextRunAt = computeNextRunAt(task.cron_expression, task.timezone);
    await db
      .update(scheduled_tasks)
      .set({ next_run_at: nextRunAt, updated_at: now })
      .where(eq(scheduled_tasks.id, task.id));
  }

  const outcome = await runScheduledTask({
    id: task.id,
    user_id: task.user_id,
    agent_id: task.agent_id,
    prompt: task.prompt,
    delivery_mode: task.delivery_mode,
    target_thread_id: task.target_thread_id,
    approval_mode: task.approval_mode,
  });

  await db
    .update(scheduled_tasks)
    .set({
      last_run_at: now,
      last_run_status: outcome.ok ? 'success' : 'error',
      last_run_error: outcome.error,
      last_thread_id: outcome.threadId,
      run_count: task.run_count + 1,
      updated_at: Date.now(),
    })
    .where(eq(scheduled_tasks.id, task.id));

  // 历史留档：详情页的「最近执行」就靠这张表回溯产出会话
  await db.insert(scheduled_task_runs).values({
    id: crypto.randomUUID(),
    task_id: task.id,
    user_id: task.user_id,
    thread_id: outcome.threadId,
    status: outcome.ok ? 'success' : 'error',
    error: outcome.error,
    trigger: options.trigger,
    started_at: now,
    finished_at: Date.now(),
    duration_ms: outcome.durationMs,
  });

  options.log?.(
    { taskId: task.id, ok: outcome.ok, threadId: outcome.threadId, durationMs: outcome.durationMs },
    outcome.ok ? 'Scheduled task finished' : 'Scheduled task failed',
  );

  return outcome;
}

/**
 * 取出所有到点的启用任务。
 *
 * @param now - 当前时间戳
 * @param limit - 单轮最多处理数量
 * @returns 待执行任务行
 */
export async function findDueTasks(now: number, limit = 20): Promise<ScheduledTaskRow[]> {
  const db = getDb();
  return db
    .select()
    .from(scheduled_tasks)
    .where(and(eq(scheduled_tasks.status, 'active'), lte(scheduled_tasks.next_run_at, now)))
    .limit(limit);
}
