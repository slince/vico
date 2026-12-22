// @vico/server - list_scheduled_tasks 工具测试（只读策略、字段拼装、暂停过滤）

import { describe, expect, it, vi } from 'vitest';
import type { ToolCallContext } from '@vico/tool';
import type { AgentManager } from '../../../services/agent/agent-manager.js';
import type { AgentDetail } from '../../../services/agent/types.js';
import type { ScheduledTaskRow } from '../../../scheduled/service.js';
import { createListScheduledTasksTool } from '../list-scheduled-tasks-tool.js';
import type { ScheduledTaskService } from '../scheduled-task-tool-support.js';

/** 构造 Agent 详情（只填工具会读到的字段） */
function makeAgent(id: string, name: string): AgentDetail {
  return {
    id,
    name,
    avatar_icon: 'bot',
    avatar_color: 'slate',
    system_prompt: '',
    model_id: 'm1',
    temperature: 0.7,
    rag_mode: 'auto',
    max_steps: 10,
    enabled: 1,
    kb_id: null,
    is_default: 0,
    owner_id: null,
    is_shared: 0,
    voice_asr_model_id: null,
    voice_tts_model_id: null,
    voice_config: null,
    card_config: null,
    created_at: 0,
    updated_at: 0,
  };
}

/** 构造一条已落库的定时任务 */
function makeRow(overrides: Partial<ScheduledTaskRow> = {}): ScheduledTaskRow {
  return {
    id: 'task-1',
    user_id: 'u1',
    name: '每日构建巡检',
    prompt: '检查最新构建状态',
    agent_id: 'agent-1',
    schedule_type: 'daily',
    schedule_config: '{"minute":30,"hour":9}',
    cron_expression: '30 9 * * *',
    timezone: 'Asia/Shanghai',
    delivery_mode: 'new-thread',
    approval_mode: 'readonly',
    target_thread_id: null,
    status: 'active',
    next_run_at: 1_700_000_000_000,
    last_run_at: null,
    last_run_status: null,
    last_run_error: null,
    last_thread_id: null,
    run_count: 0,
    created_at: 0,
    updated_at: 0,
    ...overrides,
  };
}

/**
 * 组装只读工具与依赖桩。
 *
 * 服务层用桩：工具测试只验证「字段怎么拼、身份从哪来、服务被怎么调用」。
 */
function setup(options: { agents?: AgentDetail[]; rows?: ScheduledTaskRow[] } = {}) {
  const agents = options.agents ?? [makeAgent('agent-1', '运维助手'), makeAgent('agent-2', '日报助手')];
  const rows = options.rows ?? [];

  const list = vi.fn(async () => agents);
  const agentManager = {
    getById: vi.fn(async (id: string) => agents.find((a) => a.id === id) ?? null),
    list,
  } as unknown as AgentManager;

  const listTasks = vi.fn(async () => rows);
  const service = { listTasks } as unknown as ScheduledTaskService;

  const tool = createListScheduledTasksTool({ agentManager, service });

  /** 构造带用户身份的执行上下文 */
  const ctxOf = (userId: string | undefined, agentId = 'agent-1') =>
    ({ session: { thread: { userId, agentId } } }) as unknown as ToolCallContext;

  const run = (args: { include_paused?: boolean }, ctx = ctxOf('u1')) =>
    tool.execute({ id: 'call-1', name: tool.name, args }, ctx);

  return { tool, run, listTasks };
}

describe('list_scheduled_tasks', () => {
  it('policy=auto / kind=readonly：只读放行', () => {
    const { tool } = setup();
    expect(tool.name).toBe('list_scheduled_tasks');
    expect(tool.policy).toBe('auto');
    expect(tool.kind).toBe('readonly');
  });

  it('按会话用户查询，不透传入参里的用户', async () => {
    const { run, listTasks } = setup();
    await run({});
    expect(listTasks).toHaveBeenCalledWith('u1');
  });

  it('会话未绑定用户时拒绝', async () => {
    const { run } = setup();
    await expect(run({}, {} as unknown as ToolCallContext))
      .rejects.toThrow('当前会话未绑定用户');
  });

  it('附带 Agent 名与可读的下次运行时间', async () => {
    const { run } = setup({ rows: [makeRow()] });
    const out = await run({});

    expect(out.total).toBe(1);
    expect(out.tasks[0]).toMatchObject({
      id: 'task-1',
      agent_name: '运维助手',
      status: 'active',
      cron: '30 9 * * *',
    });
    expect(out.tasks[0]!.next_run_at_text).toBeTruthy();
  });

  it('include_paused=false 时过滤掉暂停任务', async () => {
    const { run } = setup({
      rows: [makeRow({ id: 't-active' }), makeRow({ id: 't-paused', status: 'paused' })],
    });
    const out = await run({ include_paused: false });
    expect(out.total).toBe(1);
    expect(out.tasks[0]!.id).toBe('t-active');
  });

  it('Agent 已删除时 agent_name 降级为空串而不是报错', async () => {
    const { run } = setup({ rows: [makeRow({ agent_id: 'agent-gone' })] });
    const out = await run({});
    expect(out.tasks[0]!.agent_name).toBe('');
  });
});
