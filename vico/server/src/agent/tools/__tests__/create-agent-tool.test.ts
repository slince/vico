// @vico/server - create_agent 工具测试（审批策略、模型/Skill 校验、创建参数）

import { describe, expect, it, vi } from 'vitest';
import type { Skill } from '@vico/skill';
import type { ToolCallContext } from '@vico/tool';
import type { AgentManager } from '../../../services/agent/agent-manager.js';
import type { ModelManager } from '../../../services/model/model-manager.js';
import type { ModelConfigRow } from '../../../services/model/types.js';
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

/** 组装工具与依赖桩 */
function setup(options: {
  models?: ModelConfigRow[];
  skills?: Skill[];
} = {}) {
  const models = options.models ?? [makeModel('m1', 1), makeModel('m2')];
  const skills = options.skills ?? [makeSkill('pdf'), makeSkill('sheet')];

  const create = vi.fn(async (input: Record<string, unknown>) => ({
    id: 'agent-1',
    name: input.name as string,
    skills: (input.skills as string[]) ?? [],
    temperature: (input.temperature as number | undefined) ?? 0.7,
    max_steps: (input.max_steps as number | undefined) ?? 10,
  }));

  const agentManager = { create } as unknown as AgentManager;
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

  return { tool, create, run, modelManager };
}

describe('createCreateAgentTool', () => {
  it('policy 为 always：无论审批模式都强制要求审批', () => {
    const { tool } = setup();
    expect(tool.name).toBe('create_agent');
    expect(tool.policy).toBe('always');
    expect(tool.kind).toBe('mutation');
  });

  it('未指定 model_id 时使用默认对话模型', async () => {
    const { run, create } = setup();
    const out = await run({ name: '周报助手' });

    expect(out.model_id).toBe('m1');
    expect(out.model_name).toBe('model-m1');
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      name: '周报助手',
      model_id: 'm1',
      skills: [],
    }));
  });

  it('未配置对话模型时报错（不落库）', async () => {
    const { run, create } = setup({ models: [] });
    await expect(run({ name: 'x' })).rejects.toThrow(/尚未配置对话模型/);
    expect(create).not.toHaveBeenCalled();
  });

  it('embedding 等非对话模型不参与选择', async () => {
    const { run } = setup({ models: [makeModel('emb', 1, 'embedding'), makeModel('chat1')] });
    const out = await run({ name: 'x' });
    expect(out.model_id).toBe('chat1');
  });

  it('model_id 不存在时报错并列出可用模型', async () => {
    const { run } = setup();
    await expect(run({ name: 'x', model_id: 'nope' })).rejects.toThrow(/模型不存在：nope/);
  });

  it('绑定不存在的 Skill 时报错', async () => {
    const { run, create } = setup();
    await expect(run({ name: 'x', skills: ['pdf', 'ghost'] })).rejects.toThrow(/Skill 不存在：ghost/);
    expect(create).not.toHaveBeenCalled();
  });

  it('Skill 名称去重后写入', async () => {
    const { run } = setup();
    const out = await run({ name: 'x', skills: ['pdf', 'pdf', 'sheet'] });
    expect(out.skills).toEqual(['pdf', 'sheet']);
  });
});