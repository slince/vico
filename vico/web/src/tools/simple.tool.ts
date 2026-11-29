/**
 * 简单工具定义（前端）。
 *
 * 对应服务端 packages/core/src/tool/builtin/basic/todo-tool.ts，
 * 参数 schema 与服务端 inputSchema/outputSchema 保持一致。
 * todo_write 为 auto（无需审批）。
 */
import {z} from 'zod/v4';
import {ListChecks} from 'lucide-react';
import {TodoWriteRenderer} from './ToolUIs/todo-ui';
import type {ToolRunActivitySummary, ToolRunActivityText, VicoToolkitDefinitionEntry} from './tool-summary';

// ── todo_write ──
const todoEntrySchema = z.object({
  id: z.string().describe('任务唯一标识'),
  content: z.string().describe('任务描述'),
  status: z.enum(['pending', 'in_progress', 'completed']).describe('任务状态'),
});
const todoWriteSchema = z.object({
  tasks: z.array(todoEntrySchema).describe('任务列表（替换当前全部任务）'),
});
const todoWriteOutputSchema = z.object({
  tasks: z.array(todoEntrySchema),
  summary: z.string(),
});
export type TodoWriteArgs = z.infer<typeof todoWriteSchema>;
export type TodoWriteResult = z.infer<typeof todoWriteOutputSchema>;

/**
 * todo_write 的 RunActivity 摘要 — 关键参数是首条任务内容（缺省显示任务数）。
 */
export function summarizeTodoWrite(args: TodoWriteArgs): ToolRunActivitySummary {
  const description: ToolRunActivityText = args.tasks?.[0]?.content
    ? { key: 'tool.summarize.todoWriteOne', values: { content: args.tasks[0].content } }
    : { key: 'tool.summarize.todoWriteMany', values: { n: args.tasks?.length ?? 0 } };

  return {
    icon: ListChecks,
    description,
  };
}

export const todoWriteTool: VicoToolkitDefinitionEntry<TodoWriteArgs, TodoWriteResult> = {
  description: '创建和更新结构化任务列表，用于跟踪多步任务的执行进度。每次调用会替换全部任务列表。',
  parameters: todoWriteSchema,
  render: TodoWriteRenderer,
  summarize: summarizeTodoWrite,
};
