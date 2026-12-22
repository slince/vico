/**
 * list_scheduled_tasks 工具 — 列出当前用户的定时任务。
 *
 * 只读工具（`policy: 'auto'` + `kind: 'readonly'`）：在 readonly / workspace 等
 * 审批模式下自动放行，只有「审查模式」才会弹审批，因此不做任何写操作。
 *
 * 与 `create_scheduled_task` 分开而不是合成一个多 action 工具：`Tool.policy` 是
 * **工具级**配置，无法按 action 分支变化；合并会让「看一下我有哪些定时任务」也撞上审批。
 */
import { z } from 'zod';
import { createTool } from '@vico/tool';
import { formatRunAt } from '../../scheduled/schema.js';
import type { ScheduledTaskRow } from '../../scheduled/service.js';
import * as scheduledService from '../../scheduled/service.js';
import { resolveScope, type ScheduledTaskToolDeps } from './scheduled-task-tool-support.js';

/** 一条任务回给模型的结构（只挑模型需要复述的字段） */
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
const inputSchema = z.object({
  /** 是否包含已暂停任务；默认包含，便于模型回答「为什么没跑」 */
  include_paused: z.boolean().optional().describe('是否包含已暂停的任务，默认 true'),
});

/** list_scheduled_tasks 出参 */
const outputSchema = z.object({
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

export type ListScheduledTasksToolInput = z.infer<typeof inputSchema>;
export type ListScheduledTasksToolOutput = z.infer<typeof outputSchema>;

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
    inputSchema,
    outputSchema,
    execute: async (args, ctx) => {
      const { userId } = resolveScope(ctx);
      const caller = { userId, role: 'user' as const };
      const [rows, agents] = await Promise.all([
        service.listTasks(userId),
        deps.agentManager.list(caller),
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
