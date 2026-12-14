// @vico/server - 定时任务工具测试（审批策略、身份来源、运行时机折算、条数上限、投递校验）

import { describe, expect, it, vi } from 'vitest';
import type { ToolCallContext } from '@vico/tool';
import type { AgentManager } from '../../../services/agent/agent-manager.js';
import type { ThreadManager } from '../../../services/thread/thread-manager.js';
import type { AgentDetail } from '../../../services/agent/types.js';
import type { ScheduledTaskRow } from '../../../scheduled/service.js';
import {
  MAX_TASKS_PER_USER,
  createCreateScheduledTaskTool,
  createListScheduledTasksTool,
  type CreateScheduledTaskToolInput,
} from '../scheduled-task-tool.js';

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
 * 组装工具与依赖桩。
 *
 * 服务层用桩：工具测试只验证「参数怎么校验、身份从哪来、服务被怎么调用」，
 * 真库行为由 service 自己的测试覆盖。
 */
function setup(options: {
  agents?: AgentDetail[];
  rows?: ScheduledTaskRow[];
  threadOwnedByUser?: boolean;
} = {}) {
  const agents = options.agents ?? [makeAgent('agent-1', '运维助手'), makeAgent('agent-2', '日报助手')];
  const rows = options.rows ?? [];

  const getById = vi.fn(async (id: string) => agents.find((a) => a.id === id) ?? null);
  const list = vi.fn(async () => agents);
  const agentManager = { getById, list } as unknown as AgentManager;

  const getThread = vi.fn(async () =>
    options.threadOwnedByUser === false ? null : { id: 'thread-9' });
  const threadManager = { getById: getThread } as unknown as ThreadManager;

  const createTask = vi.fn(async (input: Record<string, unknown>) =>
    makeRow({
      id: 'task-new',
      name: input.name as string,
      prompt: input.prompt as string,
      agent_id: input.agentId as string,
      cron_expression: input.cron as string,
      timezone: input.timezone as string,
      delivery_mode: input.deliveryMode as string,
      approval_mode: input.approvalMode as string,
      target_thread_id: (input.targetThreadId as string | null) ?? null,
    }),
  );
  const listTasks = vi.fn(async () => rows);

  const service = { createTask, listTasks } as unknown as Parameters<
    typeof createCreateScheduledTaskTool
  >[0]['service'];

  const createTool_ = createCreateScheduledTaskTool({ agentManager, threadManager, service });
  const listTool = createListScheduledTasksTool({ agentManager, service });

  /** 构造带用户身份的执行上下文 */
  const ctxOf = (userId: string | undefined, agentId = 'agent-1') =>
    ({ session: { thread: { userId, agentId } } }) as unknown as ToolCallContext;

  const runCreate = (args: CreateScheduledTaskToolInput, ctx = ctxOf('u1')) =>
    createTool_.execute({ id: 'call-1', name: createTool_.name, args }, ctx);

  const runList = (args: { include_paused?: boolean }, ctx = ctxOf('u1')) =>
    listTool.execute({ id: 'call-2', name: listTool.name, args }, ctx);

  return { createTool: createTool_, listTool, runCreate, runList, createTask, listTasks, getThread };
}

describe('create_scheduled_task', () => {
  it('policy=always / kind=mutation：落库前必须审批', () => {
    const { createTool } = setup();
    expect(createTool.name).toBe('create_scheduled_task');
    expect(createTool.policy).toBe('always');
    expect(createTool.kind).toBe('mutation');
  });

  it('daily 09:30 折算成 `30 9 * * *`，身份取自会话而非入参', async () => {
    const { runCreate, createTask } = setup();
    const out = await runCreate({
      prompt: '检查最新构建状态',
      schedule: { type: 'daily', hour: 9, minute: 30 },
    });

    expect(createTask).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u1',
      agentId: 'agent-1',
      name: '检查最新构建状态',
      cron: '30 9 * * *',
      timezone: 'Asia/Shanghai',
      scheduleType: 'daily',
      approvalMode: 'readonly',
      deliveryMode: 'new-thread',
      enabled: true,
    }));
    expect(out.cron).toBe('30 9 * * *');
    expect(out.approval_mode).toBe('readonly');
  });

  it('未命名时从提示词首行派生任务名，超长截断', async () => {
    const { runCreate, createTask } = setup();
    await runCreate({
      prompt: '每天早上把昨天的订单数据汇总成一张表格发到工作群里面去\n第二行不参与命名',
      schedule: { type: 'hourly', minute: 0 },
    });

    const name = createTask.mock.calls[0]![0].name as string;
    expect(name.length).toBeLessThanOrEqual(25);
    expect(name.endsWith('…')).toBe(true);
  });

  it('会话未绑定用户时拒绝，不兜底成全局任务', async () => {
    const { runCreate, createTask } = setup();
    await expect(runCreate(
      { prompt: 'x', schedule: { type: 'daily', hour: 9, minute: 0 } },
      ({} as unknown as ToolCallContext),
    )).rejects.toThrow('当前会话未绑定用户');
    expect(createTask).not.toHaveBeenCalled();
  });

  it('自定义 cron 非法时拒绝', async () => {
    const { runCreate } = setup();
    await expect(runCreate({
      prompt: 'x',
      schedule: { type: 'custom', cron: '99 * * * *' },
    })).rejects.toThrow('运行时机不合法');
  });

  it('时区非法时拒绝', async () => {
    const { runCreate } = setup();
    await expect(runCreate({
      prompt: 'x',
      schedule: { type: 'daily', hour: 9, minute: 0 },
      timezone: 'Mars/Olympus',
    })).rejects.toThrow('时区不合法');
  });

  it('Agent 不存在时拒绝', async () => {
    const { runCreate } = setup();
    await expect(runCreate({
      prompt: 'x',
      schedule: { type: 'daily', hour: 9, minute: 0 },
      agent_id: 'agent-x',
    })).rejects.toThrow('所选 Agent 不存在');
  });

  it('条数达上限时拒绝', async () => {
    const rows = Array.from({ length: MAX_TASKS_PER_USER }, (_, i) => makeRow({ id: `t-${i}` }));
    const { runCreate } = setup({ rows });
    await expect(runCreate({
      prompt: 'x',
      schedule: { type: 'daily', hour: 9, minute: 0 },
    })).rejects.toThrow(`定时任务已达上限（${MAX_TASKS_PER_USER} 条）`);
  });

  it('投递到不属于自己的会话时拒绝', async () => {
    const { runCreate, getThread } = setup({ threadOwnedByUser: false });
    await expect(runCreate({
      prompt: 'x',
      schedule: { type: 'daily', hour: 9, minute: 0 },
      delivery: { mode: 'existing-thread', threadId: 'thread-9' },
    })).rejects.toThrow('所选会话不存在或无权访问');
    expect(getThread).toHaveBeenCalledWith('u1', 'thread-9', { limit: 1 });
  });

  it('投递到已有会话时透传 target_thread_id', async () => {
    const { runCreate, createTask } = setup();
    await runCreate({
      prompt: 'x',
      schedule: { type: 'weekly', weekday: 1, hour: 8, minute: 0 },
      delivery: { mode: 'existing-thread', threadId: 'thread-9' },
    });

    expect(createTask).toHaveBeenCalledWith(expect.objectContaining({
      cron: '0 8 * * 1',
      deliveryMode: 'existing-thread',
      targetThreadId: 'thread-9',
    }));
  });

  it('显式指定 agent_id 时覆盖当前会话的 Agent', async () => {
    const { runCreate, createTask } = setup();
    await runCreate({
      prompt: 'x',
      agent_id: 'agent-2',
      schedule: { type: 'hourly', minute: 15 },
    });
    expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'agent-2' }));
  });
});

describe('list_scheduled_tasks', () => {
  it('policy=auto / kind=readonly：只读放行', () => {
    const { listTool } = setup();
    expect(listTool.name).toBe('list_scheduled_tasks');
    expect(listTool.policy).toBe('auto');
    expect(listTool.kind).toBe('readonly');
  });

  it('附带 Agent 名与可读的下次运行时间', async () => {
    const { runList } = setup({ rows: [makeRow()] });
    const out = await runList({});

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
    const { runList } = setup({
      rows: [makeRow({ id: 't-active' }), makeRow({ id: 't-paused', status: 'paused' })],
    });
    const out = await runList({ include_paused: false });
    expect(out.total).toBe(1);
    expect(out.tasks[0]!.id).toBe('t-active');
  });

  it('Agent 已删除时 agent_name 降级为空串而不是报错', async () => {
    const { runList } = setup({ rows: [makeRow({ agent_id: 'agent-gone' })] });
    const out = await runList({});
    expect(out.tasks[0]!.agent_name).toBe('');
  });
});
