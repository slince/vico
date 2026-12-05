/**
 * 定时任务 API — 列表 / 详情 / 创建 / 更新 / 删除 / 暂停 / 恢复 / 立即运行。
 *
 * 校验分两层：zod 管「形状与取值域」，业务规则（Agent 是否存在、会话是否归属当前用户、
 * cron 是否可解析、时间区是否合法）在 handler 里补，错误统一 400 + 可读中文原因。
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { Variables } from '../index.js';
import { getAuthContext } from './helpers.js';
import { getContainer } from '../container.js';
import { scheduleToCron, type ScheduleConfig, type ScheduleType } from '../scheduled/cron.js';
import {
  createTask,
  deleteTask,
  executeTask,
  getTask,
  listTaskRuns,
  listTasks,
  parseScheduleConfig,
  pauseTask,
  resumeTask,
  updateTask,
  type ScheduledTaskRow,
} from '../scheduled/service.js';

/** 任务名长度上限 */
const NAME_MAX = 64;
/** 提示词长度上限 */
const PROMPT_MAX = 8000;

/** 运行时机：选项联动，不同类型带不同字段 */
const scheduleSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hourly'), minute: z.number().int().min(0).max(59) }),
  z.object({
    type: z.literal('daily'),
    hour: z.number().int().min(0).max(23),
    minute: z.number().int().min(0).max(59),
  }),
  z.object({
    type: z.literal('weekly'),
    weekday: z.number().int().min(0).max(6),
    hour: z.number().int().min(0).max(23),
    minute: z.number().int().min(0).max(59),
  }),
  z.object({ type: z.literal('custom'), cron: z.string().min(1).max(120) }),
]);

/** 投递方式：选已有会话时必须带目标会话 */
const deliverySchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('new-thread') }),
  z.object({ mode: z.literal('existing-thread'), threadId: z.string().min(1) }),
]);

const createBodySchema = z.object({
  name: z.string().trim().min(1, '任务名称不能为空').max(NAME_MAX, `任务名称不能超过 ${NAME_MAX} 个字符`),
  prompt: z.string().trim().min(1, '提示词不能为空').max(PROMPT_MAX, `提示词不能超过 ${PROMPT_MAX} 个字符`),
  agentId: z.string().min(1, '请选择 Agent'),
  schedule: scheduleSchema,
  delivery: deliverySchema,
  /** 审批策略：无人值守只开放两档 */
  approvalMode: z.enum(['readonly', 'full-access']).optional(),
  timezone: z.string().min(1).max(64).optional(),
  /** 创建时是否直接启用，默认启用 */
  enabled: z.boolean().optional(),
});

const updateBodySchema = z.object({
  name: z.string().trim().min(1, '任务名称不能为空').max(NAME_MAX).optional(),
  prompt: z.string().trim().min(1, '提示词不能为空').max(PROMPT_MAX).optional(),
  agentId: z.string().min(1).optional(),
  schedule: scheduleSchema.optional(),
  delivery: deliverySchema.optional(),
  approvalMode: z.enum(['readonly', 'full-access']).optional(),
  timezone: z.string().min(1).max(64).optional(),
});

/** 校验 IANA 时区是否可用 */
function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** 运行时机参数转 cron，顺带抽出要落库的 config */
function toCronAndConfig(schedule: z.infer<typeof scheduleSchema>): {
  cron: string;
  type: ScheduleType;
  config: ScheduleConfig;
} | null {
  const config: ScheduleConfig = {};
  if (schedule.type === 'custom') {
    config.cron = schedule.cron.trim().replace(/\s+/g, ' ');
  } else {
    config.minute = schedule.minute;
    if (schedule.type !== 'hourly') config.hour = schedule.hour;
    if (schedule.type === 'weekly') config.weekday = schedule.weekday;
  }
  const cron = scheduleToCron(schedule.type, config);
  return cron ? { cron, type: schedule.type, config } : null;
}

/** 出参 DTO — 前端直接消费，避免 camelCase 转换散落在页面里 */
function toDto(row: ScheduledTaskRow, agentName: string | null) {
  return {
    id: row.id,
    name: row.name,
    prompt: row.prompt,
    agentId: row.agent_id,
    agentName,
    schedule: {
      type: row.schedule_type as ScheduleType,
      config: parseScheduleConfig(row.schedule_config),
    },
    cron: row.cron_expression,
    timezone: row.timezone,
    delivery: {
      mode: row.delivery_mode as 'new-thread' | 'existing-thread',
      threadId: row.target_thread_id,
    },
    approvalMode: row.approval_mode as 'readonly' | 'full-access',
    status: row.status as 'active' | 'paused',
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    lastRunStatus: row.last_run_status as 'success' | 'error' | null,
    lastRunError: row.last_run_error,
    lastThreadId: row.last_thread_id,
    runCount: row.run_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * 读取 Agent 名称映射（一次查询覆盖整页），失败时降级为空表。
 *
 * @returns id → name
 */
async function loadAgentNames(): Promise<Map<string, string>> {
  const agentManager = getContainer().get('agentManager');
  const agents = (await agentManager.list()) as Array<{ id: string; name: string }>;
  return new Map(agents.map((a) => [a.id, a.name]));
}

export function scheduledTaskRoutes(app: Hono<{ Variables: Variables }>) {
  /** GET /api/v1/scheduled-tasks — 当前用户的全部定时任务 */
  app.get('/api/v1/scheduled-tasks', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const [rows, agentNames] = await Promise.all([listTasks(auth.userId), loadAgentNames()]);
    return c.json(rows.map((row) => toDto(row, agentNames.get(row.agent_id) ?? null)));
  });

  /** GET /api/v1/scheduled-tasks/:id — 任务详情 */
  app.get('/api/v1/scheduled-tasks/:id', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const row = await getTask(auth.userId, c.req.param('id'));
    if (!row) return c.json({ error: '定时任务不存在' }, 404);

    const agentNames = await loadAgentNames();
    return c.json(toDto(row, agentNames.get(row.agent_id) ?? null));
  });

  /** GET /api/v1/scheduled-tasks/:id/runs — 最近执行记录（含产出会话标题） */
  app.get('/api/v1/scheduled-tasks/:id/runs', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const row = await getTask(auth.userId, c.req.param('id'));
    if (!row) return c.json({ error: '定时任务不存在' }, 404);

    const limitParam = Number(c.req.query('limit'));
    const limit = Number.isFinite(limitParam)
      ? Math.min(Math.max(Math.trunc(limitParam), 1), 50)
      : 10;

    const runs = await listTaskRuns(auth.userId, row.id, limit);
    return c.json(runs);
  });

  /** POST /api/v1/scheduled-tasks — 新建任务 */
  app.post('/api/v1/scheduled-tasks', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const parsed = createBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? '参数不合法' }, 400);
    }
    const body = parsed.data;

    // Agent 必须存在
    const agentManager = getContainer().get('agentManager');
    const agent = await agentManager.getById(body.agentId);
    if (!agent) return c.json({ error: '所选 Agent 不存在' }, 400);

    // 运行时机 → cron
    const normalized = toCronAndConfig(body.schedule);
    if (!normalized) {
      return c.json({ error: '运行时机不合法，自定义 cron 需为标准五段格式' }, 400);
    }

    // 时区
    const timezone = body.timezone ?? 'Asia/Shanghai';
    if (!isValidTimezone(timezone)) return c.json({ error: '时区不合法' }, 400);

    // 投递目标会话必须存在且归属当前用户
    let targetThreadId: string | null = null;
    if (body.delivery.mode === 'existing-thread') {
      const threadManager = getContainer().get('threadManager');
      const thread = await threadManager.getById(auth.userId, body.delivery.threadId, { limit: 1 });
      if (!thread) return c.json({ error: '所选会话不存在或无权访问' }, 400);
      targetThreadId = body.delivery.threadId;
    }

    const row = await createTask({
      userId: auth.userId,
      name: body.name,
      prompt: body.prompt,
      agentId: body.agentId,
      scheduleType: normalized.type,
      scheduleConfig: normalized.config,
      cron: normalized.cron,
      timezone,
      deliveryMode: body.delivery.mode,
      targetThreadId,
      approvalMode: body.approvalMode ?? 'readonly',
      enabled: body.enabled ?? true,
    });

    return c.json(toDto(row, agent.name), 201);
  });

  /** PATCH /api/v1/scheduled-tasks/:id — 编辑任务 */
  app.patch('/api/v1/scheduled-tasks/:id', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const parsed = updateBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? '参数不合法' }, 400);
    }
    const body = parsed.data;
    const existing = await getTask(auth.userId, c.req.param('id'));
    if (!existing) return c.json({ error: '定时任务不存在' }, 404);

    if (body.agentId) {
      const agentManager = getContainer().get('agentManager');
      const agent = await agentManager.getById(body.agentId);
      if (!agent) return c.json({ error: '所选 Agent 不存在' }, 400);
    }

    if (body.timezone && !isValidTimezone(body.timezone)) {
      return c.json({ error: '时区不合法' }, 400);
    }

    let normalized: ReturnType<typeof toCronAndConfig> = null;
    if (body.schedule) {
      normalized = toCronAndConfig(body.schedule);
      if (!normalized) {
        return c.json({ error: '运行时机不合法，自定义 cron 需为标准五段格式' }, 400);
      }
    }

    let targetThreadId: string | null | undefined;
    if (body.delivery) {
      if (body.delivery.mode === 'existing-thread') {
        const threadManager = getContainer().get('threadManager');
        const thread = await threadManager.getById(auth.userId, body.delivery.threadId, { limit: 1 });
        if (!thread) return c.json({ error: '所选会话不存在或无权访问' }, 400);
        targetThreadId = body.delivery.threadId;
      } else {
        targetThreadId = null;
      }
    }

    const row = await updateTask(auth.userId, existing.id, {
      name: body.name,
      prompt: body.prompt,
      agentId: body.agentId,
      scheduleType: normalized?.type,
      scheduleConfig: normalized?.config,
      cron: normalized?.cron,
      timezone: body.timezone,
      deliveryMode: body.delivery?.mode,
      targetThreadId,
      approvalMode: body.approvalMode,
    });
    if (!row) return c.json({ error: '定时任务不存在' }, 404);

    const agentNames = await loadAgentNames();
    return c.json(toDto(row, agentNames.get(row.agent_id) ?? null));
  });

  /** DELETE /api/v1/scheduled-tasks/:id */
  app.delete('/api/v1/scheduled-tasks/:id', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const ok = await deleteTask(auth.userId, c.req.param('id'));
    if (!ok) return c.json({ error: '定时任务不存在' }, 404);
    return c.json({ success: true });
  });

  /** POST /api/v1/scheduled-tasks/:id/pause — 暂停 */
  app.post('/api/v1/scheduled-tasks/:id/pause', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const row = await pauseTask(auth.userId, c.req.param('id'));
    if (!row) return c.json({ error: '定时任务不存在' }, 404);

    const agentNames = await loadAgentNames();
    return c.json(toDto(row, agentNames.get(row.agent_id) ?? null));
  });

  /** POST /api/v1/scheduled-tasks/:id/resume — 恢复 */
  app.post('/api/v1/scheduled-tasks/:id/resume', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const row = await resumeTask(auth.userId, c.req.param('id'));
    if (!row) return c.json({ error: '定时任务不存在' }, 404);

    const agentNames = await loadAgentNames();
    return c.json(toDto(row, agentNames.get(row.agent_id) ?? null));
  });

  /** POST /api/v1/scheduled-tasks/:id/run — 立即运行（不推进排期） */
  app.post('/api/v1/scheduled-tasks/:id/run', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const row = await getTask(auth.userId, c.req.param('id'));
    if (!row) return c.json({ error: '定时任务不存在' }, 404);

    const logger = getContainer().get('logger');
    const outcome = await executeTask(row, {
      advanceSchedule: false,
      trigger: 'manual',
      log: (payload, msg) => logger.info(payload, msg),
    });

    return c.json({
      ok: outcome.ok,
      threadId: outcome.threadId,
      error: outcome.error,
      durationMs: outcome.durationMs,
    });
  });
}
