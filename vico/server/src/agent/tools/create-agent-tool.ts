/**
 * create_agent 工具 — 让 Agent 通过对话快速创建一个新 Agent。
 *
 * policy 固定为 `always`：创建 Agent 属于不可逆的配置写入，无论前端当前选择的
 * 审批模式是什么（含 full-access），服务端 `toolPolicyResolver` 都会强制暂停并
 * 要求用户审批，不依赖 approvalMode。
 *
 * 模型与 Skill 在创建前做存在性校验，避免写出「绑定不存在技能 / 没有模型」的 Agent。
 */
import { z } from 'zod';
import { createTool } from '@vico/tool';
import type { Skill } from '@vico/skill';
import type { AgentManager } from '../../services/agent/agent-manager.js';
import type { ModelManager } from '../../services/model/model-manager.js';

/** create_agent 工具依赖（由容器注入，工具自身不触碰全局容器） */
export interface CreateAgentToolDeps {
  agentManager: AgentManager;
  modelManager: ModelManager;
  /** 列出已安装的 Skill（用于校验绑定名称） */
  listSkills: () => Promise<Skill[]>;
}

/** 工具入参 */
const inputSchema = z.object({
  name: z.string().min(1).describe('Agent 名称，会显示在侧边栏与 Agent 列表'),
  system_prompt: z
    .string()
    .optional()
    .describe('系统提示词：角色、职责、输出要求与边界；不填则为通用助手'),
  model_id: z
    .string()
    .optional()
    .describe('模型 ID；不填则使用默认对话模型'),
  skills: z
    .array(z.string())
    .optional()
    .describe('要绑定的 Skill 名称列表，必须是已安装的 Skill'),
  temperature: z.number().min(0).max(2).optional().describe('采样温度，默认 0.7'),
  max_steps: z.number().int().positive().optional().describe('单轮最大工具调用步数，默认 10'),
  avatar_icon: z.string().max(32).optional().describe('头像图标 key，默认 bot'),
  avatar_color: z.string().max(24).optional().describe('头像底色 key，默认 slate'),
});

/** 工具出参 — 回给前端渲染与模型复述 */
const outputSchema = z.object({
  id: z.string(),
  name: z.string(),
  model_id: z.string(),
  model_name: z.string(),
  skills: z.array(z.string()),
  temperature: z.number(),
  max_steps: z.number(),
});

export type CreateAgentToolInput = z.infer<typeof inputSchema>;
export type CreateAgentToolOutput = z.infer<typeof outputSchema>;

/**
 * 构建 create_agent 工具。
 *
 * @param deps - Agent/模型/技能访问依赖
 * @returns 已配置 approval policy 的 Tool（`always`：每次调用都需审批）
 */
export function createCreateAgentTool(deps: CreateAgentToolDeps) {
  return createTool<CreateAgentToolInput, CreateAgentToolOutput>({
    name: 'create_agent',
    description:
      '创建一个新的 Agent（名称 + 系统提示词 + 模型 + 绑定的 Skill），创建后用户可在 Agent 页面查看并与它对话。'
      + '该操作必须经用户审批。仅在用户明确要求新建 Agent 时调用；不要在用户只是描述需求时主动创建。',
    policy: 'always',
    kind: 'mutation',
    inputSchema,
    outputSchema,
    execute: async (args) => {
      // 模型：显式指定优先，否则取默认对话模型，再退化到第一个对话模型
      const chatModels = (await deps.modelManager.list())
        .filter((m) => (m.model_type ?? 'chat') === 'chat');
      if (chatModels.length === 0) {
        throw new Error('尚未配置对话模型，请先在「设置 → 模型」中添加一个模型');
      }

      const model = args.model_id
        ? chatModels.find((m) => m.id === args.model_id)
        : chatModels.find((m) => m.is_default === 1) ?? chatModels[0];

      if (!model) {
        throw new Error(
          `模型不存在：${args.model_id}；可用模型：${chatModels.map((m) => m.id).join('、')}`,
        );
      }

      // Skill：名称必须已安装，避免创建出绑定了不存在技能的 Agent
      let skills: string[] = [];
      if (args.skills?.length) {
        const installed = new Set((await deps.listSkills()).map((s) => s.name));
        const unknown = args.skills.filter((n) => !installed.has(n));
        if (unknown.length > 0) {
          throw new Error(
            `Skill 不存在：${unknown.join('、')}；已安装：${[...installed].join('、') || '（无）'}`,
          );
        }
        skills = [...new Set(args.skills)];
      }

      const agent = await deps.agentManager.create({
        name: args.name,
        system_prompt: args.system_prompt ?? '',
        model_id: model.id,
        skills,
        ...(args.temperature !== undefined ? { temperature: args.temperature } : {}),
        ...(args.max_steps !== undefined ? { max_steps: args.max_steps } : {}),
        ...(args.avatar_icon ? { avatar_icon: args.avatar_icon } : {}),
        ...(args.avatar_color ? { avatar_color: args.avatar_color } : {}),
      });

      return {
        id: agent.id,
        name: agent.name,
        model_id: model.id,
        model_name: model.model_name,
        skills: agent.skills,
        temperature: agent.temperature,
        max_steps: agent.max_steps,
      };
    },
  });
}