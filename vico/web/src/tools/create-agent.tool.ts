/**
 * create_agent 工具定义（前端）。
 *
 * 对应服务端 server/src/agent/tools/create-agent-tool.ts，参数与输出 schema 保持一致。
 * 服务端 policy=always：每次调用都必须审批，因此 UI 不提供「始终允许」，也不写入
 * session 级放行，避免用户一次放行后绕过后续创建的审批。
 */
import {z} from 'zod/v4';
import {UserRoundPlus} from 'lucide-react';
import {CreateAgentRenderer} from './ToolUIs/create-agent-ui';
import type {ToolRunActivitySummary, VicoToolkitDefinitionEntry} from './tool-summary';

const createAgentSchema = z.object({
  name: z.string(),
  system_prompt: z.string().optional(),
  model_id: z.string().optional(),
  skills: z.array(z.string()).optional(),
  temperature: z.number().optional(),
  max_steps: z.number().int().optional(),
  avatar_icon: z.string().optional(),
  avatar_color: z.string().optional(),
});

const createAgentOutputSchema = z.object({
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
 * create_agent 的 RunActivity 摘要 — 关键参数是 Agent 名称。
 */
export function summarizeCreateAgent(args: CreateAgentArgs): ToolRunActivitySummary {
  return {
    icon: UserRoundPlus,
    description: {key: 'tool.summarize.createAgent', values: {name: args.name}},
  };
}

export const createAgentTool: VicoToolkitDefinitionEntry<CreateAgentArgs, CreateAgentResult> = {
  description: '创建一个新的 Agent（名称 + 系统提示词 + 模型 + 绑定的 Skill）。',
  parameters: createAgentSchema,
  render: CreateAgentRenderer,
  display: 'standalone' as const,
  summarize: summarizeCreateAgent,
};