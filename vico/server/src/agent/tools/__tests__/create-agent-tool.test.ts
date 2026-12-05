// @vico/server - create_agent 工具测试（审批策略、新建/更新分支、模型/Skill 校验）

import { describe, expect, it, vi } from 'vitest';
import type { Skill } from '@vico/skill';
import type { ToolCallContext } from '@vico/tool';
import type { AgentManager } from '../../../services/agent/agent-manager.js';
import type { ModelManager } from '../../../services/model/model-manager.js';
import type { ModelConfigRow } from '../../../services/model/types.js';
import type { AgentDetail } from '../../../services/agent/types.js';
import { createCreateAgentTool, type CreateAgentToolInput } from '../create-agent-tool.js';

/** 构造模型行 */
function makeModel(id: string, isDefault = 0, modelType = 'chat'): ModelConfigRow {
  return {
    id,
    provider: 'openai',
    model_name: `model-${id}`,
    api_key: 'k',
    model_type: modelType,
    is_default: isDefault,
    context_window: null,
    max_output_tokens: null,
    created_at: 0,
  };
}

/** 构造 Skill */
function makeSkill(name: string): Skill {
  return {
    name,
    description: `${name} description`,
    instructions: '',
    path: `/tmp/${name}`,
    source: 'local',
    userInvocable: true,
    references: [],
    scripts: [],
    assets: [],
  };
}

/** 构造已存在的 Agent 详情 */
function makeAgent(overrides: Partial<AgentDetail> = {}): AgentDetail {
  return {
    id: 'agent-1',
    name: '旧名字',
    avatar_icon: 'bot',
    avatar_color: 'slate',
    system_prompt: '旧提示词',
    model_id: 'm1',
    temperature: 0.7,
    rag_mode: 'auto',
    max_steps: 10,
    enabled: 1,
    builtin_tools: '{}',
    skills: [],
    kb_id: null,
    is_default: 0,
    created_at: 0,
    updated_at: 0,
    ...overrides,
  };
}

/** 组装工具与依赖桩（内存版 Agent 表） */
function setup(options: {
  models?: ModelConfigRow[];
  skills?: Skill[];
  agents?: AgentDetail[];
} = {}) {
  const models = options.models ?? [makeModel('m1', 1), makeModel('m2')];
  const skills = options.skills ?? [makeSkill('pdf'), makeSkill('sheet')];
  const store = new Map<string, AgentDetail>(
    (options.agents ?? []).map((a) => [a.id, a]),
  );

  const create = vi.fn(async (input: Record<string, unknown>) => {
    const agent = makeAgent({
      id: 'agent-new',
      name: input.name as string,
      system_prompt: (input.system_prompt as string) ?? '',
      model_id: input.model_id as string,
      skills: (input.skills as string[]) ?? [],
      temperature: (input.temperature as number | undefined) ?? 0.7,
      max_steps: (input.max_steps as number | undefined) ?? 10,
    });
    store.set(agent.id, agent);
    return agent;
  });

  const getById = vi.fn(async (id: string) => store.get(id) ?? null);

  const update = vi.fn(async (id: string, patch: Record<string, unknown>) => {
    const existing = store.get(id);
    if (!existing) throw new Error('Agent not found');
    store.set(id, { ...existing, ...(patch as Partial<AgentDetail>) } as AgentDetail);
  });

  const agentManager = { create, getById, update } as unknown as AgentManager;
  const modelManager = { list: vi.fn(async () => models) } as unknown as ModelManager;

  const tool = createCreateAgentTool({
    agentManager,
    modelManager,
    listSkills: async () => skills,
  });

  // 工具执行不读取 ctx，占位即可
  const ctx = {} as ToolCallContext;
  const run = (args: CreateAgentToolInput) =>
    tool.execute({ id: 'call-1', name: tool.name, args }, ctx);

  return { tool, create, update, getById, run, store };
}

describe('createCreateAgentTool', () => {
  it('policy 为 always：无论审批模式都强制要求审批', () => {
    const { tool } = setup();
    expect(tool.name).toBe('create_agent');
    expect(tool.policy).toBe('always');
    expect(tool.kind).toBe('mutation');
  });

  it('新建：未指定 model_id 时使用默认对话模型', async () => {
    const { run, create } = setup();
    const out = await run({ name: '周报助手' });

    expect(out.mode).toBe('created');
    expect(out.model_id).toBe('m1');
    expect(out.model_name).toBe('model-m1');
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      name: '周报助手',
      model_id: 'm1',
      skills: [],
    }));
  });

  it('新建：缺少 name 时报错（不落库）', async () => {
    const { run, create } = setup();
    await expect(run({ system_prompt: 'x' })).rejects.toThrow(/需要提供 name/);
    expect(create).not.toHaveBeenCalled();
  });

  it('新建：未配置对话模型时报错（不落库）', async () => {
    const { run, create } = setup({ models: [] });
    await expect(run({ name: 'x' })).rejects.toThrow(/尚未配置对话模型/);
    expect(create).not.toHaveBeenCalled();
  });

  it('embedding 等非对话模型不参与选择', async () => {
    const { run } = setup({ models: [makeModel('emb', 1, 'embedding'), makeModel('chat1')] });
    const out = await run({ name: 'x' });
    expect(out.model_id).toBe('chat1');
  });

  it('新建：model_id 不存在时报错并列出可用模型', async () => {
    const { run } = setup();
    await expect(run({ name: 'x', model_id: 'nope' })).rejects.toThrow(/模型不存在：nope/);
  });

  it('新建：绑定不存在的 Skill 时报错', async () => {
    const { run, create } = setup();
    await expect(run({ name: 'x', skills: ['pdf', 'ghost'] })).rejects.toThrow(/Skill 不存在：ghost/);
    expect(create).not.toHaveBeenCalled();
  });

  it('新建：Skill 名称去重后写入', async () => {
    const { run } = setup();
    const out = await run({ name: 'x', skills: ['pdf', 'pdf', 'sheet'] });
    expect(out.skills).toEqual(['pdf', 'sheet']);
  });

  it('更新：只写显式给出的字段，其余保持原值', async () => {
    const { run, update } = setup({ agents: [makeAgent()] });
    const out = await run({ agent_id: 'agent-1', name: '新名字' });

    expect(out.mode).toBe('updated');
    expect(out.name).toBe('新名字');
    expect(out.model_id).toBe('m1');
    expect(update).toHaveBeenCalledWith('agent-1', { name: '新名字' });
  });

  it('更新：agent 不存在时报错并提示先 list_agents', async () => {
    const { run, update } = setup();
    await expect(run({ agent_id: 'nope', name: 'x' })).rejects.toThrow(/Agent 不存在：nope/);
    expect(update).not.toHaveBeenCalled();
  });

  it('更新：没有任何可更新字段时报错', async () => {
    const { run, update } = setup({ agents: [makeAgent()] });
    await expect(run({ agent_id: 'agent-1' })).rejects.toThrow(/没有需要更新的字段/);
    expect(update).not.toHaveBeenCalled();
  });

  it('更新：传 skills 空数组表示解绑全部', async () => {
    const { run, update } = setup({ agents: [makeAgent({ skills: ['pdf'] })] });
    const out = await run({ agent_id: 'agent-1', skills: [] });
    expect(out.skills).toEqual([]);
    expect(update).toHaveBeenCalledWith('agent-1', { skills: [] });
  });

  it('更新：切换模型后回填新的 model_name', async () => {
    const { run } = setup({ agents: [makeAgent()] });
    const out = await run({ agent_id: 'agent-1', model_id: 'm2' });
    expect(out.model_id).toBe('m2');
    expect(out.model_name).toBe('model-m2');
  });

  it('更新：切换模型时校验模型存在', async () => {
    const { run, update } = setup({ agents: [makeAgent()] });
    await expect(run({ agent_id: 'agent-1', model_id: 'ghost' })).rejects.toThrow(/模型不存在：ghost/);
    expect(update).not.toHaveBeenCalled();
  });
});