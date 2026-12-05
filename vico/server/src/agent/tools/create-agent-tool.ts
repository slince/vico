/**
 * create_agent 工具 — 通过对话新建 Agent，或更新已有 Agent。
 *
 * 两种模式由 `agent_id` 区分：
 * - 不传 `agent_id`：新建；
 * - 传 `agent_id`：更新该 Agent，只改显式给出的字段（未给出保持原值）。
 * 需要拿到 Agent ID 时先调用 `list_agents`。
 *
 * policy 固定为 `always`：Agent 配置属于不可逆写入，无论前端当前选择的审批模式
 * 是什么（含 full-access），服务端 `toolPolicyResolver` 都会强制暂停并要求用户审批。
 *
 * 模型与 Skill 在写入前做存在性校验，避免写出「绑定不存在技能 / 没有模型」的 Agent。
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
  agent_id: z
    .string()
    .optional()
    .describe('要更新的 Agent ID；传入则更新该 Agent，不传则新建。ID 可先用 list_agents 获取'),
  name: z
    .string()
    .min(1)
    .optional()
    .describe('Agent 名称（新建时必填；更新时省略表示保留原名）'),
  system_prompt: z
    .string()
    .optional()
    .describe('系统提示词：角色、职责、输出要求与边界；不填则为通用助手'),
  model_id: z
    .string()
    .optional()
    .describe('模型 ID；新建时不填用默认对话模型，更新时不填保持原模型'),
  skills: z
    .array(z.string())
    .optional()
    .describe('要绑定的 Skill 名称列表（全量覆盖），必须是已安装的 Skill；更新时传空数组表示解绑全部'),
  temperature: z.number().min(0).max(2).optional().describe('采样温度，默认 0.7'),
  max_steps: z.number().int().positive().optional().describe('单轮最大工具调用步数，默认 10'),
  avatar_icon: z.string().max(32).optional().describe('头像图标 key，默认 bot'),
  avatar_color: z.string().max(24).optional().describe('头像底色 key，默认 slate'),
});

/** 工具出参 — 回给前端渲染与模型复述 */
const outputSchema = z.object({
  /** 本次是新建还是更新 */
  mode: z.enum(['created', 'updated']),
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
 * 构建 create_agent 工具（新建 + 更新）。
 *
 * @param deps - Agent/模型/技能访问依赖
 * @returns 已配置 approval policy 的 Tool（`always`：每次调用都需审批）
 */
export function createCreateAgentTool(deps: CreateAgentToolDeps) {
  return createTool<CreateAgentToolInput, CreateAgentToolOutput>({
    name: 'create_agent',
    description:
      '创建新的 Agent，或更新已有 Agent 的名称/系统提示词/模型/绑定 Skill。'
      + '新建时不传 agent_id；更新时传 agent_id（先用 list_agents 查询）并只给出要改的字段。'
      + '该操作必须经用户审批，仅在用户明确要求新建或修改 Agent 时调用。',
    policy: 'always',
    kind: 'mutation',
    inputSchema,
    outputSchema,
    execute: async (args) => {
      // 对话模型：显式指定优先，新建时缺省取默认对话模型，再退化到第一个对话模型
      const chatModels = (await deps.modelManager.list())
        .filter((m) => (m.model_type ?? 'chat') === 'chat');

      // Skill 名称校验（两种模式共用），undefined 表示「不修改」
      const skills = args.skills === undefined
        ? undefined
        : await resolveSkillNames(deps, args.skills);

      if (args.agent_id) {
        return updateAgent(deps, chatModels, args, skills);
      }

      return createAgent(deps, chatModels, args, skills ?? []);
    },
  });
}

/** 已配置的对话模型行（只取工具需要的字段） */
type ChatModel = Awaited<ReturnType<ModelManager['list']>>[number];

/**
 * 校验并去重 Skill 名称。
 *
 * @throws 存在未安装的 Skill 名称时抛错，并列出已安装项
 */
async function resolveSkillNames(deps: CreateAgentToolDeps, names: string[]): Promise<string[]> {
  const installed = new Set((await deps.listSkills()).map((s) => s.name));
  const unknown = names.filter((n) => !installed.has(n));
  if (unknown.length > 0) {
    throw new Error(
      `Skill 不存在：${unknown.join('、')}；已安装：${[...installed].join('、') || '（无）'}`,
    );
  }
  return [...new Set(names)];
}

/** 按 id 取模型名（模型可能已被删除，取不到时返回空串） */
function modelNameOf(models: ChatModel[], modelId: string): string {
  return models.find((m) => m.id === modelId)?.model_name ?? '';
}

/** 新建分支 */
async function createAgent(
  deps: CreateAgentToolDeps,
  chatModels: ChatModel[],
  args: CreateAgentToolInput,
  skills: string[],
): Promise<CreateAgentToolOutput> {
  if (!args.name) {
    throw new Error('新建 Agent 需要提供 name');
  }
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
    mode: 'created',
    id: agent.id,
    name: agent.name,
    model_id: model.id,
    model_name: model.model_name,
    skills: agent.skills,
    temperature: agent.temperature,
    max_steps: agent.max_steps,
  };
}

/** 更新分支：只写显式给出的字段，未给出的保持原值 */
async function updateAgent(
  deps: CreateAgentToolDeps,
  chatModels: ChatModel[],
  args: CreateAgentToolInput,
  skills: string[] | undefined,
): Promise<CreateAgentToolOutput> {
  const agentId = args.agent_id!;
  const existing = await deps.agentManager.getById(agentId);
  if (!existing) {
    throw new Error(`Agent 不存在：${agentId}；可先调用 list_agents 查询现有 Agent`);
  }

  if (args.model_id && chatModels.length > 0 && !chatModels.some((m) => m.id === args.model_id)) {
    throw new Error(
      `模型不存在：${args.model_id}；可用模型：${chatModels.map((m) => m.id).join('、')}`,
    );
  }

  const patch: Record<string, unknown> = {};
  if (args.name !== undefined) patch.name = args.name;
  if (args.system_prompt !== undefined) patch.system_prompt = args.system_prompt;
  if (args.model_id !== undefined) patch.model_id = args.model_id;
  if (skills !== undefined) patch.skills = skills;
  if (args.temperature !== undefined) patch.temperature = args.temperature;
  if (args.max_steps !== undefined) patch.max_steps = args.max_steps;
  if (args.avatar_icon !== undefined) patch.avatar_icon = args.avatar_icon;
  if (args.avatar_color !== undefined) patch.avatar_color = args.avatar_color;

  if (Object.keys(patch).length === 0) {
    throw new Error('没有需要更新的字段：请至少提供 name / system_prompt / model_id / skills 之一');
  }

  await deps.agentManager.update(agentId, patch);
  const updated = await deps.agentManager.getById(agentId);
  if (!updated) {
    throw new Error(`Agent 更新后读取失败：${agentId}`);
  }

  return {
    mode: 'updated',
    id: updated.id,
    name: updated.name,
    model_id: updated.model_id,
    model_name: modelNameOf(chatModels, updated.model_id),
    skills: updated.skills,
    temperature: updated.temperature,
    max_steps: updated.max_steps,
  };
}