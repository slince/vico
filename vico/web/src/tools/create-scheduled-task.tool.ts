/**
 * create_scheduled_task 工具定义（前端）。
 *
 * 对应服务端 server/src/agent/tools/create-scheduled-task-tool.ts：不传 task_id 为新建，
 * 传 task_id 为更新。服务端 policy=always，每次调用都必须审批，因此 UI 不提供
 * 「始终允许」，避免 session 级放行让模型之后无需确认就能改排期或改提示词。
 */
import {z} from 'zod/v4';
import {CalendarClock, CalendarPlus} from 'lucide-react';
import {CreateScheduledTaskRenderer} from './ToolUIs/create-scheduled-task-ui';
import type {ToolRunActivitySummary, VicoToolkitDefinitionEntry} from './tool-summary';

/** 运行时机：与服务端 scheduleSchema 同构（discriminatedUnion 保证字段联动） */
const scheduleSchema = z.discriminatedUnion('type', [
  z.object({type: z.literal('hourly'), minute: z.number().int().min(0).max(59)}),
  z.object({
    type: z.literal('daily'),
    hour: z.number().int().min(0).max(23),
    minute: z.number().int().min(0).max(59),
  }),
  z.object({
    type: z.literal('weekly'),
    weekday: z.number().int().min(0).max(6),
    hour: z.number().int().min(0).max(23),
    minute: z.number().int().min(0).max(59),
  }),
  z.object({type: z.literal('custom'), cron: z.string().min(1).max(120)}),
]);

/** 投递方式：选已有会话时必须带目标会话 ID */
const deliverySchema = z.discriminatedUnion('mode', [
  z.object({mode: z.literal('new-thread')}),
  z.object({mode: z.literal('existing-thread'), threadId: z.string().min(1)}),
]);

const createScheduledTaskSchema = z.object({
  task_id: z.string().optional(),
  prompt: z.string().optional(),
  name: z.string().optional(),
  agent_id: z.string().optional(),
  schedule: scheduleSchema.optional(),
  timezone: z.string().optional(),
  delivery: deliverySchema.optional(),
  enabled: z.boolean().optional(),
});

const createScheduledTaskOutputSchema = z.object({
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

export type CreateScheduledTaskArgs = z.infer<typeof createScheduledTaskSchema>;
export type CreateScheduledTaskResult = z.infer<typeof createScheduledTaskOutputSchema>;
export type ScheduledTaskScheduleArgs = z.infer<typeof scheduleSchema>;
export type ScheduledTaskDeliveryArgs = z.infer<typeof deliverySchema>;

/**
 * 活动摘要里的一句话长度上限 —— 模型没给 name 时会退化成提示词，需要截断。
 */
function clip(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return text.length > 24 ? `${text.slice(0, 24)}…` : text;
}

/**
 * create_scheduled_task 的 RunActivity 摘要 — 新建看任务名，更新看任务名或 task_id。
 */export function summarizeCreateScheduledTask(
  args: CreateScheduledTaskArgs,
): ToolRunActivitySummary {
  if (!args.task_id) {
    return {
      icon: CalendarPlus,
      description: {
        key: 'tool.summarize.createScheduledTask',
        values: {name: clip(args.name ?? args.prompt)},
      },
    };
  }
  return {
    icon: CalendarClock,
    description: {
      key: 'tool.summarize.updateScheduledTask',
      values: {name: clip(args.name ?? args.task_id)},
    },
  };
}

export const createScheduledTaskTool: VicoToolkitDefinitionEntry<
  CreateScheduledTaskArgs,
  CreateScheduledTaskResult
> = {
  description: '创建定时任务，或更新已有定时任务（传 task_id）。',
  parameters: createScheduledTaskSchema,
  render: CreateScheduledTaskRenderer,
  display: 'standalone' as const,
  summarize: summarizeCreateScheduledTask,
};
