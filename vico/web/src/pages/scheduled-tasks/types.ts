/**
 * 定时任务前端共享类型与纯函数。
 *
 * 表单 → 请求体、任务 → 可读文案 的转换都放在这里，列表页与详情页共用，
 * 避免两处各写一份 cron 拼装导致前后端口径不一致。
 */

/** 运行时机类型（与后端 schedule.type 一一对应） */
export type ScheduleType = 'hourly' | 'daily' | 'weekly' | 'custom';

/** 运行时机配置：不同 type 下生效字段不同 */
export interface ScheduleConfig {
  minute?: number;
  hour?: number;
  weekday?: number;
  cron?: string;
}

/** 投递方式 */
export type DeliveryMode = 'new-thread' | 'existing-thread';

/** 审批策略：无人值守只开放这两档 */
export type TaskApprovalMode = 'readonly' | 'full-access';

/** 任务状态 */
export type TaskStatus = 'active' | 'paused';

/** 任务 DTO（来自 /api/v1/scheduled-tasks） */
export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  agentId: string;
  agentName: string | null;
  schedule: { type: ScheduleType; config: ScheduleConfig };
  cron: string;
  timezone: string;
  delivery: { mode: DeliveryMode; threadId: string | null };
  approvalMode: TaskApprovalMode;
  status: TaskStatus;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastRunStatus: 'success' | 'error' | null;
  lastRunError: string | null;
  lastThreadId: string | null;
  runCount: number;
  createdAt: number;
  updatedAt: number;
}

/** 触发来源：定时到点 or 手动立即运行 */
export type TaskTrigger = 'schedule' | 'manual';

/** 一条执行记录（来自 /api/v1/scheduled-tasks/:id/runs） */
export interface ScheduledTaskRun {
  id: string;
  threadId: string | null;
  /** 产出会话标题；会话已删除时为 null */
  threadTitle: string | null;
  /** 会话已被删除：不渲染跳转链接 */
  threadMissing: boolean;
  status: 'success' | 'error';
  error: string | null;
  trigger: TaskTrigger;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
}

/** 提交给后端的 schedule 结构 */
export type SchedulePayload =
  | { type: 'hourly'; minute: number }
  | { type: 'daily'; hour: number; minute: number }
  | { type: 'weekly'; weekday: number; hour: number; minute: number }
  | { type: 'custom'; cron: string };

/** 创建 / 更新任务的请求体 */
export interface TaskPayload {
  name: string;
  prompt: string;
  agentId: string;
  schedule: SchedulePayload;
  delivery: { mode: 'new-thread' } | { mode: 'existing-thread'; threadId: string };
  approvalMode: TaskApprovalMode;
  timezone?: string;
}

/** 星期下拉的取值顺序（周一在前，符合国内使用习惯） */
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

/**
 * 校验五段 cron 表达式。
 *
 * 只做「能否被后端接受」的前置拦截：段数、数值范围、步长合法性；
 * 真正的时间推演交给后端，避免两端各写一套推演逻辑产生分歧。
 *
 * @param expression - 用户输入
 * @returns 合法返回 null，非法返回错误码（由调用方翻译）
 */
export function validateCronExpression(expression: string): 'empty' | 'segments' | 'field' | null {
  const text = expression.trim();
  if (!text) return 'empty';

  const fields = text.split(/\s+/);
  if (fields.length !== 5) return 'segments';

  const ranges: Array<[number, number]> = [
    [0, 59],
    [0, 23],
    [1, 31],
    [1, 12],
    [0, 7],
  ];

  for (let i = 0; i < 5; i += 1) {
    const [min, max] = ranges[i]!;
    for (const segment of fields[i]!.split(',')) {
      const part = segment.trim();
      if (!part) return 'field';

      const slashIndex = part.indexOf('/');
      const body = slashIndex >= 0 ? part.slice(0, slashIndex) : part;
      const stepText = slashIndex >= 0 ? part.slice(slashIndex + 1) : '';
      if (slashIndex >= 0) {
        if (!/^\d+$/.test(stepText) || Number(stepText) < 1) return 'field';
      }

      if (body === '*' || body === '?') continue;

      if (body.includes('-')) {
        const [from, to] = body.split('-');
        if (!/^\d+$/.test(from ?? '') || !/^\d+$/.test(to ?? '')) return 'field';
        const a = Number(from);
        const b = Number(to);
        if (a < min || b > max || a > b) return 'field';
        continue;
      }

      if (!/^\d+$/.test(body)) return 'field';
      const value = Number(body);
      if (value < min || value > max) return 'field';
    }
  }

  return null;
}

/**
 * 把表单里的运行时机拼成 cron，供表单预览展示。
 *
 * @param type - 运行时机类型
 * @param config - 对应配置
 * @returns cron 文本；配置不完整时返回 null
 */
export function buildCronPreview(type: ScheduleType, config: ScheduleConfig): string | null {
  if (type === 'custom') {
    const cron = (config.cron ?? '').trim().replace(/\s+/g, ' ');
    return cron || null;
  }
  const minute = config.minute;
  if (minute === undefined || minute < 0 || minute > 59) return null;
  if (type === 'hourly') return `${minute} * * * *`;

  const hour = config.hour;
  if (hour === undefined || hour < 0 || hour > 23) return null;
  if (type === 'daily') return `${minute} ${hour} * * *`;
  if (type === 'weekly') {
    const weekday = config.weekday;
    if (weekday === undefined || weekday < 0 || weekday > 6) return null;
    return `${minute} ${hour} * * ${weekday}`;
  }
  return null;
}

/**
 * 把任务还原成表单默认值。
 *
 * @param task - 任务 DTO（编辑态）
 * @returns 表单字段
 */
export function taskToFormState(task: ScheduledTask) {
  const { type, config } = task.schedule;
  return {
    name: task.name,
    prompt: task.prompt,
    agentId: task.agentId,
    scheduleType: type,
    minute: config.minute ?? 0,
    hour: config.hour ?? 9,
    weekday: config.weekday ?? 1,
    cron: type === 'custom' ? task.cron : (config.cron ?? ''),
    deliveryMode: task.delivery.mode,
    threadId: task.delivery.threadId ?? '',
    approvalMode: task.approvalMode,
  };
}

/** i18n 翻译函数的最小签名（只用到 t(key, opts)） */
type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * 把运行时机渲染成人话，列表与详情共用。
 *
 * @param task - 任务 DTO
 * @param t - scheduled-tasks 命名空间的翻译函数
 * @returns 例如「每天 09:00」「每周一 09:00」「每小时 第 15 分」「自定义 0 9 * * 1-5」
 */
export function describeTaskSchedule(task: ScheduledTask, t: Translate): string {
  const { type, config } = task.schedule;
  const pad2 = (n: number): string => String(n).padStart(2, '0');

  if (type === 'hourly') return t('schedule.descHourly', { minute: config.minute ?? 0 });
  if (type === 'daily') {
    return t('schedule.descDaily', {
      time: `${pad2(config.hour ?? 0)}:${pad2(config.minute ?? 0)}`,
    });
  }
  if (type === 'weekly') {
    return t('schedule.descWeekly', {
      weekday: t(`weekday.${config.weekday ?? 0}`),
      time: `${pad2(config.hour ?? 0)}:${pad2(config.minute ?? 0)}`,
    });
  }
  return t('schedule.descCustom', { cron: task.cron });
}
