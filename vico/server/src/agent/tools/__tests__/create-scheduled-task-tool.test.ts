// @vico/server - create_scheduled_task 工具测试
// （审批策略、身份来源、运行时机折算、条数上限、投递校验、新建/更新双模式）

import { describe, expect, it, vi } from 'vitest';
import type { ToolCallContext } from '@vico/tool';
import type { AgentManager } from '../../../services/agent/agent-manager.js';
import type { ThreadManager } from '../../../services/thread/thread-manager.js';
import type { AgentDetail } from '../../../services/agent/types.js';
import type { ScheduledTaskRow } from '../../../scheduled/service.js';
import { createCreateScheduledTaskTool } from '../create-scheduled-task-tool.js';
import {
  MAX_TASKS_PER_USER,
  type ScheduledTaskService,
} from '../scheduled-task-tool-support.js';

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
 * 组装工具与依赖桩。
 *
 * 服务层用桩：工具测试只验证「参数怎么校验、身份从哪来、服务被怎么调用」，
 * 真库行为由 service 自己的测试覆盖。
 */
function setup(options: {
  agents?: AgentDetail[];
  rows?: ScheduledTaskRow[];
  /** getTask 返回的任务；null 表示不存在 */
  task?: ScheduledTaskRow | null;
  threadOwnedByUser?: boolean;
} = {}) {
  const agents = options.agents ?? [makeAgent('agent-1', '运维助手'), makeAgent('agent-2', '日报助手')];
  const rows = options.rows ?? [];
  const stored = options.task === undefined ? makeRow() : options.task;

  const getById = vi.fn(async (id: string) => agents.find((a) => a.id === id) ?? null);
  const agentManager = { getById, list: vi.fn(async () => agents) } as unknown as AgentManager;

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

  const getTask = vi.fn(async (_userId: string, id: string) =>
    stored && stored.id === id ? stored : null);

  // 模拟 service.updateTask 的联动：cron 变化时按新 cron 重排
  const updateTask = vi.fn(async (_userId: string, id: string, input: Record<string, unknown>) =>
    stored && stored.id === id
      ? {
        ...stored,
        name: (input.name as string) ?? stored.name,
        prompt: (input.prompt as string) ?? stored.prompt,
        agent_id: (input.agentId as string) ?? stored.agent_id,
        cron_expression: (input.cron as string) ?? stored.cron_expression,
        timezone: (input.timezone as string) ?? stored.timezone,
        delivery_mode: (input.deliveryMode as string) ?? stored.delivery_mode,
        target_thread_id: input.targetThreadId !== undefined
          ? (input.targetThreadId as string | null)
          : stored.target_thread_id,
        next_run_at: input.cron === undefined ? stored.next_run_at : 1_800_000_000_000,
      }
      : null);

  const pauseTask = vi.fn(async (_userId: string, id: string) =>
    stored && stored.id === id ? { ...stored, status: 'paused', next_run_at: null } : null);
  const resumeTask = vi.fn(async (_userId: string, id: string) =>
    stored && stored.id === id ? { ...stored, status: 'active' } : null);

  const service = {
    createTask,
    listTasks,
    getTask,
    updateTask,
    pauseTask,
    resumeTask,
  } as unknown as ScheduledTaskService;

  const tool = createCreateScheduledTaskTool({ agentManager, threadManager, service });

  /** 构造带用户身份的执行上下文 */
  const ctxOf = (userId: string | undefined, agentId = 'agent-1') =>
    ({ session: { thread: { userId, agentId } } }) as unknown as ToolCallContext;

  const run = (args: Record<string, unknown>, ctx = ctxOf('u1')) =>
    tool.execute({ id: 'call-1', name: tool.name, args }, ctx);

  return {
    tool,
    run,
    createTask,
    listTasks,
    getTask,
    updateTask,
    pauseTask,
    resumeTask,
    getThread,
  };
}

describe('create_scheduled_task — 新建', () => {
  it('policy=always / kind=mutation：落库前必须审批', () => {
    const { tool } = setup();
    expect(tool.name).toBe('create_scheduled_task');
    expect(tool.policy).toBe('always');
    expect(tool.kind).toBe('mutation');
  });

  it('daily 09:30 折算成 `30 9 * * *`，身份取自会话而非入参', async () => {
    const { run, createTask } = setup();
    const out = await run({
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
    expect(out.mode).toBe('created');
    expect(out.cron).toBe('30 9 * * *');
    expect(out.approval_mode).toBe('readonly');
  });

  it('未命名时从提示词首行派生任务名，超长截断', async () => {
    const { run, createTask } = setup();
    await run({
      prompt: '每天早上把昨天的订单数据汇总成一张表格发到工作群里面去\n第二行不参与命名',
      schedule: { type: 'hourly', minute: 0 },
    });

    const name = createTask.mock.calls[0]![0].name as string;
    expect(name.length).toBeLessThanOrEqual(25);
    expect(name.endsWith('…')).toBe(true);
  });

  it('缺 prompt 或 schedule 时给出可读错误，不落库', async () => {
    const { run, createTask } = setup();
    await expect(run({ schedule: { type: 'daily', hour: 9, minute: 0 } }))
      .rejects.toThrow('必须提供 prompt');
    await expect(run({ prompt: 'x' })).rejects.toThrow('必须提供 schedule');
    expect(createTask).not.toHaveBeenCalled();
  });

  it('会话未绑定用户时拒绝，不兜底成全局任务', async () => {
    const { run, createTask } = setup();
    await expect(run(
      { prompt: 'x', schedule: { type: 'daily', hour: 9, minute: 0 } },
      {} as unknown as ToolCallContext,
    )).rejects.toThrow('当前会话未绑定用户');
    expect(createTask).not.toHaveBeenCalled();
  });

  it('自定义 cron 非法时拒绝', async () => {
    const { run } = setup();
    await expect(run({
      prompt: 'x',
      schedule: { type: 'custom', cron: '99 * * * *' },
    })).rejects.toThrow('运行时机不合法');
  });

  it('时区非法时拒绝', async () => {
    const { run } = setup();
    await expect(run({
      prompt: 'x',
      schedule: { type: 'daily', hour: 9, minute: 0 },
      timezone: 'Mars/Olympus',
    })).rejects.toThrow('时区不合法');
  });

  it('Agent 不存在时拒绝', async () => {
    const { run } = setup();
    await expect(run({
      prompt: 'x',
      schedule: { type: 'daily', hour: 9, minute: 0 },
      agent_id: 'agent-x',
    })).rejects.toThrow('所选 Agent 不存在');
  });

  it('条数达上限时拒绝', async () => {
    const rows = Array.from({ length: MAX_TASKS_PER_USER }, (_, i) => makeRow({ id: `t-${i}` }));
    const { run } = setup({ rows });
    await expect(run({
      prompt: 'x',
      schedule: { type: 'daily', hour: 9, minute: 0 },
    })).rejects.toThrow(`定时任务已达上限（${MAX_TASKS_PER_USER} 条）`);
  });

  it('投递到不属于自己的会话时拒绝', async () => {
    const { run, getThread } = setup({ threadOwnedByUser: false });
    await expect(run({
      prompt: 'x',
      schedule: { type: 'daily', hour: 9, minute: 0 },
      delivery: { mode: 'existing-thread', threadId: 'thread-9' },
    })).rejects.toThrow('所选会话不存在或无权访问');
    expect(getThread).toHaveBeenCalledWith('u1', 'thread-9', { limit: 1 });
  });

  it('投递到已有会话时透传 target_thread_id', async () => {
    const { run, createTask } = setup();
    await run({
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
    const { run, createTask } = setup();
    await run({
      prompt: 'x',
      agent_id: 'agent-2',
      schedule: { type: 'hourly', minute: 15 },
    });
    expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'agent-2' }));
  });
});

describe('create_scheduled_task — 更新', () => {
  it('传 task_id 时只 patch 显式给出的字段，并返回 mode=updated', async () => {
    const { run, createTask, updateTask } = setup();
    const out = await run({ task_id: 'task-1', prompt: '换成检查夜间构建' });

    expect(createTask).not.toHaveBeenCalled();
    expect(updateTask).toHaveBeenCalledWith('u1', 'task-1', { prompt: '换成检查夜间构建' });
    expect(out.mode).toBe('updated');
    expect(out.id).toBe('task-1');
  });

  it('任务不存在时拒绝', async () => {
    const { run, updateTask } = setup({ task: null });
    await expect(run({ task_id: 'task-nope', prompt: 'x' }))
      .rejects.toThrow('定时任务不存在');
    expect(updateTask).not.toHaveBeenCalled();
  });

  it('既没改字段也没切启用状态时拒绝，避免空写', async () => {
    const { run, updateTask } = setup();
    await expect(run({ task_id: 'task-1' })).rejects.toThrow('至少要给出一个要修改的字段');
    expect(updateTask).not.toHaveBeenCalled();
  });

  it('改运行时机时同时折算 schedule 并触发重排', async () => {
    const { run, updateTask } = setup();
    await run({ task_id: 'task-1', schedule: { type: 'weekly', weekday: 5, hour: 18, minute: 0 } });

    expect(updateTask).toHaveBeenCalledWith('u1', 'task-1', expect.objectContaining({
      scheduleType: 'weekly',
      cron: '0 18 * * 5',
    }));
  });

  it('只改时区时显式带上原 cron，让 service 重算 next_run_at', async () => {
    const { run, updateTask } = setup();
    await run({ task_id: 'task-1', timezone: 'America/New_York' });

    expect(updateTask).toHaveBeenCalledWith('u1', 'task-1', {
      timezone: 'America/New_York',
      cron: '30 9 * * *',
    });
  });

  it('enabled=false 走暂停、true 走恢复', async () => {
    const first = setup();
    await first.run({ task_id: 'task-1', enabled: false });
    expect(first.pauseTask).toHaveBeenCalledWith('u1', 'task-1');
    expect(first.updateTask).not.toHaveBeenCalled();

    const second = setup({ task: makeRow({ status: 'paused', next_run_at: null }) });
    await second.run({ task_id: 'task-1', enabled: true });
    expect(second.resumeTask).toHaveBeenCalledWith('u1', 'task-1');
  });

  it('改 agent_id 时校验 Agent 存在', async () => {
    const { run, updateTask } = setup();
    await expect(run({ task_id: 'task-1', agent_id: 'agent-x' }))
      .rejects.toThrow('所选 Agent 不存在');
    expect(updateTask).not.toHaveBeenCalled();

    await run({ task_id: 'task-1', agent_id: 'agent-2' });
    expect(updateTask).toHaveBeenCalledWith('u1', 'task-1', { agentId: 'agent-2' });
  });

  it('改投递目标时校验会话归属', async () => {
    const { run, updateTask } = setup({ threadOwnedByUser: false });
    await expect(run({
      task_id: 'task-1',
      delivery: { mode: 'existing-thread', threadId: 'thread-9' },
    })).rejects.toThrow('所选会话不存在或无权访问');
    expect(updateTask).not.toHaveBeenCalled();
  });
});
