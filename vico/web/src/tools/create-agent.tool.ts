/**
 * create_agent 工具定义（前端）。
 *
 * 对应服务端 server/src/agent/tools/create-agent-tool.ts：不传 agent_id 为新建，
 * 传 agent_id 为更新。服务端 policy=always，每次调用都必须审批，因此 UI 不提供
 * 「始终允许」，避免 session 级放行绕过后续写入的审批。
 */
import {z} from 'zod/v4';
import {UserRoundPlus} from 'lucide-react';
import {CreateAgentRenderer} from './ToolUIs/create-agent-ui';
import type {ToolRunActivitySummary, VicoToolkitDefinitionEntry} from './tool-summary';

const createAgentSchema = z.object({
  agent_id: z.string().optional(),
  name: z.string().optional(),
  system_prompt: z.string().optional(),
  model_id: z.string().optional(),
  skills: z.array(z.string()).optional(),
  temperature: z.number().optional(),
  max_steps: z.number().int().optional(),
  avatar_icon: z.string().optional(),
  avatar_color: z.string().optional(),
});

const createAgentOutputSchema = z.object({
  mode: z.enum(['created', 'updated']),
  id: z.string(),
  name: z.string(),
  model_id: z.string(),
  model_name: z.string(),
  skills: z.array(z.string()),
  temperature: z.number(),
  max_steps: z.number(),
});

export type CreateAgentArgs = z.infer<typeof createAgentSchema>;
export type CreateAgentResult = z.infer<typeof createAgentOutputSchema>;

/**
 * create_agent 的 RunActivity 摘要 — 新建看名称，更新看名称或 agent_id。
 */
export function summarizeCreateAgent(args: CreateAgentArgs): ToolRunActivitySummary {
  if (!args.agent_id) {
    return {
      icon: UserRoundPlus,
      description: {key: 'tool.summarize.createAgent', values: {name: args.name}},
    };
  }
  return {
    icon: UserRoundPlus,
    description: {
      key: 'tool.summarize.updateAgent',
      values: {name: args.name ?? args.agent_id},
    },
  };
}

export const createAgentTool: VicoToolkitDefinitionEntry<CreateAgentArgs, CreateAgentResult> = {
  description: '创建新的 Agent，或更新已有 Agent（传 agent_id）。',
  parameters: createAgentSchema,
  render: CreateAgentRenderer,
  display: 'standalone' as const,
  summarize: summarizeCreateAgent,
};