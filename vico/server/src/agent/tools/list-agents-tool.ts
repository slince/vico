/**
 * list_agents 工具 — 列出当前工作区内的全部 Agent。
 *
 * 只读工具（policy=auto / kind=readonly）：在 readonly、workspace 等审批模式下自动放行，
 * 仅在「审查模式（approve-all）」下需要审批，因此不做任何写操作、也不涉及敏感数据。
 *
 * 主要用途是给模型提供 Agent 清单：用户在要求「修改某个 Agent」时，模型先查列表拿到
 * `agent_id`，再调用 `create_agent`（传 agent_id）完成更新。
 */
import { z } from 'zod';
import { createTool, type ToolCallContext } from '@vico/tool';
import type { AgentManager } from '../../services/agent/agent-manager.js';
import { resolveAgentCaller } from './agent-tool-support.js';

/** list_agents 工具依赖 */
export interface ListAgentsToolDeps {
  agentManager: AgentManager;
}

/** system_prompt 预览长度上限（避免工具结果撑爆上下文） */
const PROMPT_PREVIEW_MAX = 200;

/** 工具出参 */
const outputSchema = z.object({
  total: z.number(),
  agents: z.array(z.object({
    id: z.string(),
    name: z.string(),
    /** 系统提示词预览（超长截断） */
    system_prompt: z.string(),
    model_id: z.string(),
    /** 模型名（模型已被删除时为空串） */
    model_name: z.string(),
    /** 1 启用 / 0 停用 */
    enabled: z.number(),
    /** 1 为默认 Agent */
    is_default: z.number(),
    updated_at: z.number(),
  })),
});

export type ListAgentsToolOutput = z.infer<typeof outputSchema>;

/**
 * 构建 list_agents 工具。
 *
 * @param deps - Agent 访问依赖
 * @returns 只读的 Agent 列表工具
 */
export function createListAgentsTool(deps: ListAgentsToolDeps) {
  return createTool<Record<string, never>, ListAgentsToolOutput>({
    name: 'list_agents',
    description:
      '列出全部 Agent 的 ID、名称、模型与启用状态。'
      + '在需要修改某个 Agent（调用 create_agent 并传 agent_id）之前，先用本工具查询。',
    policy: 'auto',
    kind: 'readonly',
    inputSchema: z.object({}),
    outputSchema,
    execute: async (_args, ctx: ToolCallContext) => {
      const caller = resolveAgentCaller(ctx);
      const agents = await deps.agentManager.list(caller);

      return {
        total: agents.length,
        agents: agents.map((a) => ({
          id: a.id,
          name: a.name,
          system_prompt: a.system_prompt.length > PROMPT_PREVIEW_MAX
            ? `${a.system_prompt.slice(0, PROMPT_PREVIEW_MAX)}…`
            : a.system_prompt,
          model_id: a.model_id,
          model_name: a.llm?.model ?? '',
          enabled: a.enabled,
          is_default: a.is_default,
          updated_at: a.updated_at,
        })),
      };
    },
  });
}