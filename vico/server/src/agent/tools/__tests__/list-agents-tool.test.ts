// @vico/server - list_agents 工具测试（只读策略、列表映射、预览截断）

import { describe, expect, it, vi } from 'vitest';
import type { ToolCallContext } from '@vico/tool';
import type { AgentManager } from '../../../services/agent/agent-manager.js';
import type { AgentDetail } from '../../../services/agent/types.js';
import { createListAgentsTool } from '../list-agents-tool.js';

/** 构造 Agent 详情（llm 仅在 list() 中填充） */
function makeAgent(overrides: Partial<AgentDetail> = {}): AgentDetail {
  return {
    id: 'agent-1',
    name: '周报助手',
    avatar_icon: 'bot',
    avatar_color: 'slate',
    system_prompt: '你是一个周报助手',
    model_id: 'm1',
    temperature: 0.7,
    rag_mode: 'auto',
    max_steps: 10,
    enabled: 1,
    kb_id: null,
    is_default: 1,
    owner_id: null,
    is_shared: 0,
    voice_asr_model_id: null,
    voice_tts_model_id: null,
    voice_config: null,
    card_config: null,
    created_at: 0,
    updated_at: 123,
    llm: { provider: 'openai', model: 'gpt-x', context_window: null, max_output_tokens: null },
    ...overrides,
  };
}

/** 组装工具与 AgentManager 桩 */
function setup(agents: AgentDetail[]) {
  const list = vi.fn(async () => agents);
  const tool = createListAgentsTool({ agentManager: { list } as unknown as AgentManager });
  const ctx = { session: { thread: { userId: 'test-user' } } } as ToolCallContext;
  const run = () => tool.execute(
    { id: 'call-1', name: tool.name, args: {} },
    ctx,
  );
  return { tool, list, run };
}

describe('createListAgentsTool', () => {
  it('只读 + auto 策略（review 模式之外默认放行）', () => {
    const { tool } = setup([]);
    expect(tool.name).toBe('list_agents');
    expect(tool.kind).toBe('readonly');
    expect(tool.policy).toBe('auto');
  });

  it('映射 Agent 关键字段与模型名', async () => {
    const { run } = setup([makeAgent()]);
    const out = await run();

    expect(out.total).toBe(1);
    expect(out.agents[0]).toEqual({
      id: 'agent-1',
      name: '周报助手',
      system_prompt: '你是一个周报助手',
      model_id: 'm1',
      model_name: 'gpt-x',
      enabled: 1,
      is_default: 1,
      updated_at: 123,
    });
  });

  it('模型已删除时 model_name 为空串', async () => {
    const { run } = setup([makeAgent({ llm: undefined })]);
    const out = await run();
    expect(out.agents[0]?.model_name).toBe('');
  });

  it('system_prompt 超长时截断并加省略号', async () => {
    const { run } = setup([makeAgent({ system_prompt: 'a'.repeat(300) })]);
    const out = await run();
    const preview = out.agents[0]!.system_prompt;
    expect(preview).toHaveLength(201);
    expect(preview.endsWith('…')).toBe(true);
  });

  it('空列表返回 total=0', async () => {
    const { run } = setup([]);
    const out = await run();
    expect(out).toEqual({ total: 0, agents: [] });
  });
});