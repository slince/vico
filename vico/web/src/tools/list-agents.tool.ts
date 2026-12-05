/**
 * list_agents 工具定义（前端）。
 *
 * 对应服务端 server/src/agent/tools/list-agents-tool.ts，无入参，返回全部 Agent 摘要。
 * 服务端为只读工具（policy=auto / kind=readonly），常规审批模式下不会打断用户。
 */
import {z} from 'zod/v4';
import {Users} from 'lucide-react';
import {ListAgentsRenderer} from './ToolUIs/list-agents-ui';
import type {ToolRunActivitySummary, VicoToolkitDefinitionEntry} from './tool-summary';

const listAgentsSchema = z.object({});

const listAgentsOutputSchema = z.object({
  total: z.number(),
  agents: z.array(z.object({
    id: z.string(),
    name: z.string(),
    system_prompt: z.string(),
    model_id: z.string(),
    model_name: z.string(),
    skills: z.array(z.string()),
    enabled: z.number(),
    is_default: z.number(),
    updated_at: z.number(),
  })),
});

export type ListAgentsArgs = z.infer<typeof listAgentsSchema>;
export type ListAgentsResult = z.infer<typeof listAgentsOutputSchema>;

/**
 * list_agents 的 RunActivity 摘要 — 无参数，固定文案。
 */
export function summarizeListAgents(_args: ListAgentsArgs): ToolRunActivitySummary {
  return {
    icon: Users,
    description: {key: 'tool.summarize.listAgents'},
  };
}

export const listAgentsTool: VicoToolkitDefinitionEntry<ListAgentsArgs, ListAgentsResult> = {
  description: '列出全部 Agent（ID / 名称 / 模型 / 绑定 Skill / 启用状态）。',
  parameters: listAgentsSchema,
  render: ListAgentsRenderer,
  display: 'standalone' as const,
  summarize: summarizeListAgents,
};