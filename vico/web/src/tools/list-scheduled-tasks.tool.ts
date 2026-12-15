/**
 * list_scheduled_tasks 工具定义（前端）。
 *
 * 对应服务端 server/src/agent/tools/list-scheduled-tasks-tool.ts：只读（policy=auto /
 * kind=readonly），无审批打断，返回当前用户的定时任务快照。字段与出参 schema 保持
 * 一一对应，schema 漂移时前端会直接抛解析错误，而不是静默渲染空白卡片。
 */
import {z} from 'zod/v4';
import {CalendarClock} from 'lucide-react';
import {ListScheduledTasksRenderer} from './ToolUIs/list-scheduled-tasks-ui';
import type {ToolRunActivitySummary, VicoToolkitDefinitionEntry} from './tool-summary';

const listScheduledTasksSchema = z.object({
  include_paused: z.boolean().optional(),
});

const scheduledTaskItemSchema = z.object({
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
});

const listScheduledTasksOutputSchema = z.object({
  total: z.number(),
  tasks: z.array(scheduledTaskItemSchema),
});

export type ListScheduledTasksArgs = z.infer<typeof listScheduledTasksSchema>;
export type ListScheduledTasksResult = z.infer<typeof listScheduledTasksOutputSchema>;
export type ScheduledTaskItem = z.infer<typeof scheduledTaskItemSchema>;

/**
 * list_scheduled_tasks 的 RunActivity 摘要 — 无参数，固定文案。
 */
export function summarizeListScheduledTasks(_args: ListScheduledTasksArgs): ToolRunActivitySummary {
  return {
    icon: CalendarClock,
    description: {key: 'tool.summarize.listScheduledTasks'},
  };
}

export const listScheduledTasksTool: VicoToolkitDefinitionEntry<
  ListScheduledTasksArgs,
  ListScheduledTasksResult
> = {
  description: '列出当前用户的定时任务（cron / 下次运行 / 启用状态 / 上次结果）。',
  parameters: listScheduledTasksSchema,
  render: ListScheduledTasksRenderer,
  display: 'standalone' as const,
  summarize: summarizeListScheduledTasks,
};
