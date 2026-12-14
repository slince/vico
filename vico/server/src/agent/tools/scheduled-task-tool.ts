/**
 * 定时任务工具 — 让模型在对话里查看与创建定时任务。
 *
 * 定位是 **server 级工具**，不放 `@vico/tool` 的 `basicTools`：它依赖 drizzle 表
 * （`scheduled_tasks`）、`scheduled/service.ts` 与 server 的 Manager，属于应用层能力，
 * 塞进框架包会让 SDK 消费者被迫携带业务表结构。
 *
 * 拆成两个工具而不是一个多 action 大工具：`Tool.policy` 是**工具级**配置，无法按 action
 * 分支变化。若合并，「看一下我有哪些定时任务」这种只读动作也会撞上 `always` 审批弹窗。
 * 因此：
 * - `list_scheduled_tasks`：`kind: 'readonly'` + `policy: 'auto'`，直接放行；
 * - `create_scheduled_task`：`kind: 'mutation'` + `policy: 'always'`，与 `create_agent`
 *   一致，由服务端 `toolPolicyResolver` 强制暂停并要求用户审批。
 *
 * 写入身份不从参数里取：`user_id` 一律来自 `ctx.session.thread.userId`（`resolveThread`
 * 建线程时写入、复用时校验归属），避免模型拿到越权入口。
 */
import { z } from 'zod';
import { createTool, type ToolCallContext } from '@vico/tool';
import type { AgentManager } from '../../services/agent/agent-manager.js';
import type { ThreadManager } from '../../services/thread/thread-manager.js';
import {
  DEFAULT_TIMEZONE,
  TASK_PROMPT_MAX,
  TASK_NAME_MAX,
  deliverySchema,
  formatRunAt,
  isValidTimezone,
  scheduleSchema,
  toCronAndConfig,
} from '../../scheduled/schema.js';
import * as scheduledService from '../../scheduled/service.js';
import type { ScheduledTaskRow } from '../../scheduled/service.js';

/** 每个用户允许的定时任务条数上限（防模型被诱导无限建任务） */
export const MAX_TASKS_PER_USER = 20;

/** 未显式命名时，从提示词里截一个任务名 */
const DERIVED_NAME_MAX = 24;

/** 定时任务服务子集（默认取真实实现，测试可注入桩） */
export type ScheduledTaskService = Pick<typeof scheduledService, 'listTasks' | 'createTask'>;

/** 只读工具依赖（由容器注入，工具自身不触碰全局容器） */
export interface ScheduledTaskToolDeps {
  /** 把 agent_id 翻译成名字 */
  agentManager: AgentManager;
  /** 覆盖定时任务服务实现，仅测试使用 */
  service?: ScheduledTaskService;
}

/** 写入工具依赖：额外需要校验「投递到已有会话」的归属 */
export interface CreateScheduledTaskToolDeps extends ScheduledTaskToolDeps {
  /** 校验目标会话存在且归属当前用户 */
  threadManager: ThreadManager;
}

/** 运行上下文里解析出的用户与 Agent 归属 */
interface ToolScope {
  userId: string;
  agentId: string;
}

/**
 * 从工具执行上下文解析写入身份。
 *
 * @param ctx - 工具执行上下文
 * @returns 当前会话所属用户与 Agent
 * @throws 会话未绑定用户/缺少 Agent 时抛可读错误，绝不兜底成全局任务
 */
function resolveScope(ctx: ToolCallContext): ToolScope {
  const thread = ctx.session?.thread;
  const userId = thread?.userId;
  if (!userId) {
    throw new Error('当前会话未绑定用户，无法管理定时任务');
  }
  const agentId = thread?.agentId;
  if (!agentId) {
    throw new Error('当前会话缺少 Agent 上下文，无法创建定时任务');
  }
  return { userId, agentId };
}

/**
 * 从提示词派生任务名：取首行、压掉多余空白、按长度截断。
 *
 * @param prompt - 任务提示词
 * @returns 任务名
 */
function deriveName(prompt: string): string {
  const firstLine = prompt.trim().split('\n')[0]?.trim() ?? '';
  if (!firstLine) return '定时任务';
  return firstLine.length > DERIVED_NAME_MAX
    ? `${firstLine.slice(0, DERIVED_NAME_MAX)}…`
    : firstLine;
}

/** 一条任务回给模型的结构（只挑模型需要复述的字段，不回 system_prompt 之类大块内容） */
function toTaskItem(row: ScheduledTaskRow, agentName: string) {
  return {
    id: row.id,
    name: row.name,
    agent_id: row.agent_id,
    agent_name: agentName,
    cron: row.cron_expression,
    timezone: row.timezone,
    status: row.status as 'active' | 'paused',
    next_run_at: row.next_run_at,
    next_run_at_text: formatRunAt(row.next_run_at, row.timezone),
    last_run_status: row.last_run_status as 'success' | 'error' | null,
    last_run_at: row.last_run_at,
    run_count: row.run_count,
  };
}

/** list_scheduled_tasks 入参 */
const listInputSchema = z.object({
  /** 是否包含已暂停任务；默认包含，便于模型回答「为什么没跑」 */
  include_paused: z.boolean().optional().describe('是否包含已暂停的任务，默认 true'),
});

/** list_scheduled_tasks 出参 */
const listOutputSchema = z.object({
  total: z.number(),
  tasks: z.array(z.object({
    id: z.string(),
    name: z.string(),
    agent_id: z.string(),
    agent_name: z.string(),
    cron: z.string(),
    timezone: z.string(),
    status: z.enum(['active', 'paused']),
    next_run_at: z.number().nullable(),
    next_run_at_text: z.string().nullable(),
    last_run_status: z.enum(['success', 'error']).nullable(),
    last_run_at: z.number().nullable(),
    run_count: z.number(),
  })),
});

export type ListScheduledTasksToolInput = z.infer<typeof listInputSchema>;
export type ListScheduledTasksToolOutput = z.infer<typeof listOutputSchema>;

/** create_scheduled_task 入参 */
const createInputSchema = z.object({
  prompt: z
    .string()
    .trim()
    .min(1, '提示词不能为空')
    .max(TASK_PROMPT_MAX, `提示词不能超过 ${TASK_PROMPT_MAX} 个字符`)
    .describe('任务每次执行时发给 Agent 的完整指令，写清目标、要查的东西和输出要求'),
  name: z
    .string()
    .trim()
    .min(1)
    .max(TASK_NAME_MAX, `任务名称不能超过 ${TASK_NAME_MAX} 个字符`)
    .optional()
    .describe('任务名称；不传时从提示词首行派生'),
  agent_id: z
    .string()
    .min(1)
    .optional()
    .describe('执行任务的 Agent ID；不传则用当前对话的 Agent'),
  schedule: scheduleSchema.describe(
    '运行时机：hourly 传 minute；daily 传 hour+minute；weekly 传 weekday(0=周日)+hour+minute；custom 传五段 cron',
  ),
  timezone: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe(`IANA 时区，默认 ${DEFAULT_TIMEZONE}`),
  delivery: deliverySchema
    .optional()
    .describe('结果投递方式：new-thread 每次新建会话（默认）；existing-thread 追加到指定会话'),
  enabled: z.boolean().optional().describe('是否立即启用，默认 true'),
});

/** create_scheduled_task 出参 */
const createOutputSchema = z.object({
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

export type CreateScheduledTaskToolInput = z.infer<typeof createInputSchema>;
export type CreateScheduledTaskToolOutput = z.infer<typeof createOutputSchema>;

/**
 * 构建 list_scheduled_tasks 工具（只读，自动放行）。
 *
 * @param deps - Agent 访问依赖
 * @returns 只读 Tool
 */
export function createListScheduledTasksTool(deps: ScheduledTaskToolDeps) {
  const service = deps.service ?? scheduledService;

  return createTool<ListScheduledTasksToolInput, ListScheduledTasksToolOutput>({
    name: 'list_scheduled_tasks',
    description:
      '列出当前用户的定时任务，含 cron、下次运行时间、启用状态与上次执行结果。'
      + '用户问「我有哪些定时任务」「那个每天的任务还在跑吗」时调用。',
    policy: 'auto',
    kind: 'readonly',
    inputSchema: listInputSchema,
    outputSchema: listOutputSchema,
    execute: async (args, ctx) => {
      const { userId } = resolveScope(ctx);
      const [rows, agents] = await Promise.all([
        service.listTasks(userId),
        deps.agentManager.list(),
      ]);
      const nameOf = new Map(agents.map((a) => [a.id, a.name]));
      const visible = args.include_paused === false
        ? rows.filter((row) => row.status === 'active')
        : rows;

      return {
        total: visible.length,
        tasks: visible.map((row) => toTaskItem(row, nameOf.get(row.agent_id) ?? '')),
      };
    },
  });
}

/**
 * 构建 create_scheduled_task 工具（写入，每次需审批）。
 *
 * @param deps - Agent / 会话 / 定时任务服务依赖
 * @returns 已配置 `policy: 'always'` 的 Tool
 */
export function createCreateScheduledTaskTool(deps: CreateScheduledTaskToolDeps) {
  const service = deps.service ?? scheduledService;

  return createTool<CreateScheduledTaskToolInput, CreateScheduledTaskToolOutput>({
    name: 'create_scheduled_task',
    description:
      '为当前用户创建一个定时任务：按指定时间自动启动一次 Agent 会话来执行 prompt。'
      + '该操作必须经用户审批，仅在用户明确要求「每天/每周/定时帮我做某事」时调用；'
      + '创建前先用 list_scheduled_tasks 确认是否已有同类任务。',
    policy: 'always',
    kind: 'mutation',
    inputSchema: createInputSchema,
    outputSchema: createOutputSchema,
    execute: async (args, ctx) => {
      const scope = resolveScope(ctx);

      // 运行时机 → cron：页面与对话走同一套折算，落库后只认 cron 一个字段
      const normalized = toCronAndConfig(args.schedule);
      if (!normalized) {
        throw new Error('运行时机不合法，自定义 cron 需为标准五段格式');
      }

      const timezone = args.timezone ?? DEFAULT_TIMEZONE;
      if (!isValidTimezone(timezone)) {
        throw new Error(`时区不合法：${timezone}`);
      }

      // 执行任务的 Agent：默认是当前对话的 Agent，显式指定时校验存在
      const agentId = args.agent_id ?? scope.agentId;
      const agent = await deps.agentManager.getById(agentId);
      if (!agent) {
        throw new Error('所选 Agent 不存在');
      }

      // 条数上限：给模型一个明确的拒绝理由，而不是让它无限建任务
      const existing = await service.listTasks(scope.userId);
      if (existing.length >= MAX_TASKS_PER_USER) {
        throw new Error(
          `定时任务已达上限（${MAX_TASKS_PER_USER} 条），请先暂停或删除不再需要的任务`,
        );
      }

      // 投递目标会话必须存在且归属当前用户
      let targetThreadId: string | null = null;
      let deliveryMode: 'new-thread' | 'existing-thread' = 'new-thread';
      if (args.delivery?.mode === 'existing-thread') {
        const thread = await deps.threadManager.getById(scope.userId, args.delivery.threadId, { limit: 1 });
        if (!thread) {
          throw new Error('所选会话不存在或无权访问');
        }
        deliveryMode = 'existing-thread';
        targetThreadId = args.delivery.threadId;
      }

      const row = await service.createTask({
        userId: scope.userId,
        name: args.name ?? deriveName(args.prompt),
        prompt: args.prompt,
        agentId,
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

      return {
        id: row.id,
        name: row.name,
        agent_id: row.agent_id,
        agent_name: agent.name,
        cron: row.cron_expression,
        timezone: row.timezone,
        delivery_mode: row.delivery_mode as 'new-thread' | 'existing-thread',
        approval_mode: 'readonly',
        status: row.status as 'active' | 'paused',
        next_run_at: row.next_run_at,
        next_run_at_text: formatRunAt(row.next_run_at, row.timezone),
      };
    },
  });
}
