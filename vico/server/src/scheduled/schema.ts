/**
 * 定时任务入参 schema — API 层（`api/scheduled-tasks.ts`）与 Agent 工具
 * （`agent/tools/scheduled-task-tool.ts`）共用同一份定义。
 *
 * 抽出来的原因：两条入口校验的必须是同一套规则（运行时机联动、投递方式联动、字段长度），
 * 各自写一份迟早会漂移 —— 比如 API 允许 `hourly` 不带 `hour`，工具却要求带，模型就会
 * 拿到一条「页面能建、对话建不了」的任务。
 *
 * 这里只放「形状与取值域」；业务规则（Agent 是否存在、会话归属、任务条数上限）留在
 * 各自 handler / 工具里，因为它们依赖运行上下文，不是纯函数。
 */
import { z } from 'zod';
import { scheduleToCron, type ScheduleConfig, type ScheduleType } from './cron.js';

/** 任务名长度上限 */
export const TASK_NAME_MAX = 64;
/** 提示词长度上限 */
export const TASK_PROMPT_MAX = 8000;
/** 未指定时区时的默认值 —— 与 `scheduled_tasks.timezone` 的列默认值保持一致 */
export const DEFAULT_TIMEZONE = 'Asia/Shanghai';

/**
 * 运行时机：选项联动，不同类型带不同字段。
 *
 * - `hourly`：每小时的第 N 分
 * - `daily`：每天的 H:M
 * - `weekly`：每周 W 的 H:M（0 为周日）
 * - `custom`：直接给五段 cron
 */
export const scheduleSchema = z.discriminatedUnion('type', [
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
export const deliverySchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('new-thread') }),
  z.object({ mode: z.literal('existing-thread'), threadId: z.string().min(1) }),
]);

/** 运行时机（已解析） */
export type ScheduleInput = z.infer<typeof scheduleSchema>;
/** 投递方式（已解析） */
export type DeliveryInput = z.infer<typeof deliverySchema>;

/**
 * 校验 IANA 时区是否可用。
 *
 * @param timezone - 待校验时区名
 * @returns 合法返回 true
 */
export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/**
 * 运行时机参数转 cron，顺带抽出要落库的 config。
 *
 * @param schedule - 已通过 zod 校验的运行时机
 * @returns cron + 类型 + 回显用配置；配置非法时返回 null
 */
export function toCronAndConfig(schedule: ScheduleInput): {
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

/**
 * 把毫秒时间戳格式化成指定时区里给人看的时间。
 *
 * 模型需要能向用户复述「下次 12 月 16 日 09:00 执行」，只给一个 1734… 的数字没用。
 *
 * @param at - 毫秒时间戳；null 表示未排期
 * @param timezone - 任务时区
 * @returns 可读时间；未排期返回 null
 */
export function formatRunAt(at: number | null, timezone: string): string | null {
  if (at === null) return null;
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: isValidTimezone(timezone) ? timezone : DEFAULT_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    }).format(new Date(at));
  } catch {
    return null;
  }
}
