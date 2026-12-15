/**
 * create_scheduled_task 工具 — 新建定时任务，或更新已有任务。
 *
 * 两种模式由 `task_id` 区分（与 `create_agent` 的约定一致）：
 * - 不传 `task_id`：新建，必须给出 `prompt` + `schedule`；
 * - 传 `task_id`：更新该任务，只改显式给出的字段，未给出的保持原值。
 *   不知道 ID 时先调 `list_scheduled_tasks`。
 *
 * `policy: 'always'` + `kind: 'mutation'`：落库前必须经用户审批，服务端
 * `toolPolicyResolver` 会强制暂停（即便前端当前选了 full-access）。
 *
 * 写入身份不从参数里取：`user_id` 一律来自 `ctx.session.thread.userId`，
 * `agent_id` 缺省用当前对话的 Agent —— 避免模型拿到越权入口。
 */
import { z } from 'zod';
import { createTool } from '@vico/tool';
import {
  DEFAULT_TIMEZONE,
  TASK_NAME_MAX,
  TASK_PROMPT_MAX,
  deliverySchema,
  formatRunAt,
  isValidTimezone,
  scheduleSchema,
  toCronAndConfig,
} from '../../scheduled/schema.js';
import type { UpdateTaskInput } from '../../scheduled/service.js';
import type { ScheduledTaskRow } from '../../scheduled/service.js';
import * as scheduledService from '../../scheduled/service.js';
import {
  MAX_TASKS_PER_USER,
  assertAgentAccessible,
  deriveName,
  resolveDelivery,
  resolveScope,
  type CreateScheduledTaskToolDeps,
  type ScheduledTaskService,
  type ToolScope,
} from './scheduled-task-tool-support.js';

/** 入参：新建与更新共用，字段全部可选，按模式在 execute 里补校验 */
const inputSchema = z.object({
  task_id: z
    .string()
    .min(1)
    .optional()
    .describe(
      '要更新的定时任务 ID；传入则走更新模式，只改显式给出的字段。'
      + '不传则新建。ID 可先用 list_scheduled_tasks 获取',
    ),
  prompt: z
    .string()
    .trim()
    .min(1, '提示词不能为空')
    .max(TASK_PROMPT_MAX, `提示词不能超过 ${TASK_PROMPT_MAX} 个字符`)
    .optional()
    .describe('任务每次执行时发给 Agent 的完整指令（新建时必填）'),
  name: z
    .string()
    .trim()
    .min(1)
    .max(TASK_NAME_MAX, `任务名称不能超过 ${TASK_NAME_MAX} 个字符`)
    .optional()
    .describe('任务名称；新建时不传则从提示词首行派生'),
  agent_id: z
    .string()
    .min(1)
    .optional()
    .describe('执行任务的 Agent ID；不传则用当前对话的 Agent'),
  schedule: scheduleSchema
    .optional()
    .describe(
      '运行时机（新建时必填）：hourly 传 minute；daily 传 hour+minute；'
      + 'weekly 传 weekday(0=周日)+hour+minute；custom 传五段 cron',
    ),
  timezone: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe(`IANA 时区，新建时默认 ${DEFAULT_TIMEZONE}；更新时不传则保持原值`),
  delivery: deliverySchema
    .optional()
    .describe('结果投递方式：new-thread 每次新建会话（默认）；existing-thread 追加到指定会话'),
  enabled: z
    .boolean()
    .optional()
    .describe('新建时表示是否立即启用（默认 true）；更新时 false 暂停、true 恢复'),
});

/** 出参：模式 + 任务快照，供前端渲染与模型复述 */
const outputSchema = z.object({
  mode: z.enum(['created', 'updated']),
  id: z.string(),
  name: z.string(),
  agent_id: z.string(),
  agent_name: z.string(),
  cron: z.string(),
  timezone: z.string(),
  delivery_mode: z.enum(['new-thread', 'existing-thread']),
  approval_mode: z.literal('readonly'),
  status: z.enum(['active', 'paused']),
  next_run_at: z.number().nullable(),
  next_run_at_text: z.string().nullable(),
});

export type CreateScheduledTaskToolInput = z.infer<typeof inputSchema>;
export type CreateScheduledTaskToolOutput = z.infer<typeof outputSchema>;

/**
 * 把任务行转成工具出参。
 *
 * @param row - 定时任务行
 * @param agentName - Agent 名（已被删除时为空串）
 * @returns 不含 mode 的出参主体
 */
function toOutput(row: ScheduledTaskRow, agentName: string) {
  return {
    id: row.id,
    name: row.name,
    agent_id: row.agent_id,
    agent_name: agentName,
    cron: row.cron_expression,
    timezone: row.timezone,
    delivery_mode: row.delivery_mode as 'new-thread' | 'existing-thread',
    approval_mode: 'readonly' as const,
    status: row.status as 'active' | 'paused',
    next_run_at: row.next_run_at,
    next_run_at_text: formatRunAt(row.next_run_at, row.timezone),
  };
}

/**
 * 新建分支。
 *
 * @param deps - 工具依赖
 * @param service - 定时任务服务
 * @param scope - 当前用户与 Agent
 * @param args - 工具入参
 * @returns 新建出的任务
 */
async function createTask(
  deps: CreateScheduledTaskToolDeps,
  service: ScheduledTaskService,
  scope: ToolScope,
  args: CreateScheduledTaskToolInput,
): Promise<CreateScheduledTaskToolOutput> {
  if (!args.prompt) {
    throw new Error('新建定时任务时必须提供 prompt（每次执行要发给 Agent 的指令）');
  }
  if (!args.schedule) {
    throw new Error('新建定时任务时必须提供 schedule（运行时机）');
  }

  // 运行时机 → cron：页面与对话走同一套折算，落库后只认 cron 一个字段
  const normalized = toCronAndConfig(args.schedule);
  if (!normalized) {
    throw new Error('运行时机不合法，自定义 cron 需为标准五段格式');
  }

  const timezone = args.timezone ?? DEFAULT_TIMEZONE;
  if (!isValidTimezone(timezone)) {
    throw new Error(`时区不合法：${timezone}`);
  }

  const agent = await assertAgentAccessible(deps, args.agent_id ?? scope.agentId);

  // 条数上限：给模型一个明确的拒绝理由，而不是让它无限建任务
  const existing = await service.listTasks(scope.userId);
  if (existing.length >= MAX_TASKS_PER_USER) {
    throw new Error(
      `定时任务已达上限（${MAX_TASKS_PER_USER} 条），请先暂停或删除不再需要的任务`,
    );
  }

  const { deliveryMode, targetThreadId } = await resolveDelivery(deps, scope.userId, args.delivery);

  const row = await service.createTask({
    userId: scope.userId,
    name: args.name ?? deriveName(args.prompt),
    prompt: args.prompt,
    agentId: agent.id,
    scheduleType: normalized.type,
    scheduleConfig: normalized.config,
    cron: normalized.cron,
    timezone,
    deliveryMode,
    targetThreadId,
    // 无人值守只允许只读：模型不能给自己开 full-access
    approvalMode: 'readonly',
    enabled: args.enabled ?? true,
  });

  return { mode: 'created', ...toOutput(row, agent.name) };
}

/**
 * 更新分支：只改显式给出的字段。
 *
 * @param deps - 工具依赖
 * @param service - 定时任务服务
 * @param scope - 当前用户与 Agent
 * @param args - 工具入参（`task_id` 必填）
 * @returns 更新后的任务
 */
async function updateTask(
  deps: CreateScheduledTaskToolDeps,
  service: ScheduledTaskService,
  scope: ToolScope,
  args: CreateScheduledTaskToolInput,
): Promise<CreateScheduledTaskToolOutput> {
  const taskId = args.task_id!;
  const existing = await service.getTask(scope.userId, taskId);
  if (!existing) {
    throw new Error('定时任务不存在');
  }

  const patch: UpdateTaskInput = {};

  if (args.name !== undefined) patch.name = args.name;
  if (args.prompt !== undefined) patch.prompt = args.prompt;

  if (args.agent_id !== undefined) {
    const agent = await assertAgentAccessible(deps, args.agent_id);
    patch.agentId = agent.id;
  }

  if (args.timezone !== undefined) {
    if (!isValidTimezone(args.timezone)) {
      throw new Error(`时区不合法：${args.timezone}`);
    }
    patch.timezone = args.timezone;
  }

  if (args.schedule !== undefined) {
    const normalized = toCronAndConfig(args.schedule);
    if (!normalized) {
      throw new Error('运行时机不合法，自定义 cron 需为标准五段格式');
    }
    patch.scheduleType = normalized.type;
    patch.scheduleConfig = normalized.config;
    patch.cron = normalized.cron;
  } else if (args.timezone !== undefined) {
    // service.updateTask 只在 cron 变化时重算 next_run_at；仅改时区时显式带上原 cron
    // 触发重排，否则下次运行时间仍按旧时区算出来。
    patch.cron = existing.cron_expression;
  }

  if (args.delivery !== undefined) {
    const { deliveryMode, targetThreadId } = await resolveDelivery(deps, scope.userId, args.delivery);
    patch.deliveryMode = deliveryMode;
    patch.targetThreadId = targetThreadId;
  }

  const enabledTouched = args.enabled !== undefined;
  if (Object.keys(patch).length === 0 && !enabledTouched) {
    throw new Error('更新定时任务时至少要给出一个要修改的字段');
  }

  let row = existing;
  if (Object.keys(patch).length > 0) {
    const updated = await service.updateTask(scope.userId, existing.id, patch);
    if (!updated) throw new Error('定时任务不存在');
    row = updated;
  }

  // enabled 走暂停/恢复语义：恢复从当前时刻重排，不补跑暂停期间的积压
  if (enabledTouched) {
    const toggled = args.enabled
      ? await service.resumeTask(scope.userId, existing.id)
      : await service.pauseTask(scope.userId, existing.id);
    if (toggled) row = toggled;
  }

  const agent = await deps.agentManager.getById(row.agent_id);
  return { mode: 'updated', ...toOutput(row, agent?.name ?? '') };
}

/**
 * 构建 create_scheduled_task 工具（新建 + 更新）。
 *
 * @param deps - Agent / 会话 / 定时任务服务依赖
 * @returns 已配置 `policy: 'always'` 的 Tool
 */
export function createCreateScheduledTaskTool(deps: CreateScheduledTaskToolDeps) {
  const service = deps.service ?? scheduledService;

  return createTool<CreateScheduledTaskToolInput, CreateScheduledTaskToolOutput>({
    name: 'create_scheduled_task',
    description:
      '创建定时任务，或更新已有定时任务。新建时不传 task_id，必须给出 prompt 与 schedule；'
      + '更新时传 task_id（先用 list_scheduled_tasks 查询）并只给出要改的字段，'
      + '传 enabled=false 即暂停、true 即恢复。'
      + '该操作必须经用户审批，仅在用户明确要求定时执行或修改既有任务时调用。',
    policy: 'always',
    kind: 'mutation',
    inputSchema,
    outputSchema,
    execute: async (args, ctx) => {
      const scope = resolveScope(ctx);
      return args.task_id
        ? updateTask(deps, service, scope, args)
        : createTask(deps, service, scope, args);
    },
  });
}
