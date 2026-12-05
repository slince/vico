/**
 * 定时任务调度器 — 服务进程内的分钟级轮询。
 *
 * 不做分布式锁：定时任务依附在单实例 API 进程上，多实例部署需要先换成 DB 抢占。
 * 同一进程内用 running 集合兜住重入，单轮串行执行，避免同时打满模型配额。
 */
import type { Logger } from 'pino';
import { executeTask, findDueTasks } from './service.js';

/** 轮询间隔：30s 足够覆盖分钟级精度，又不会频繁扫表 */
const TICK_INTERVAL_MS = 30_000;

/** 当前进程内正在执行的任务 ID */
const running = new Set<string>();

let timer: NodeJS.Timeout | null = null;
/** 上一轮还没跑完时跳过本轮，避免任务叠加 */
let ticking = false;

/**
 * 执行一轮扫描：捞到点任务并逐个跑完。
 *
 * @param logger - 服务日志
 */
async function tick(logger: Logger): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const due = await findDueTasks(Date.now());
    for (const task of due) {
      if (running.has(task.id)) continue;
      running.add(task.id);
      try {
        await executeTask(task, {
          advanceSchedule: true,
          trigger: 'schedule',
          log: (payload, msg) => logger.info(payload, msg),
        });
      } catch (err) {
        logger.error({ err, taskId: task.id }, 'Scheduled task crashed');
      } finally {
        running.delete(task.id);
      }
    }
  } catch (err) {
    logger.error({ err }, 'Scheduler tick failed');
  } finally {
    ticking = false;
  }
}

/**
 * 启动调度器（幂等，重复调用不会叠加定时器）。
 *
 * @param logger - 服务日志
 */
export function startScheduler(logger: Logger): void {
  if (timer) return;
  timer = setInterval(() => {
    void tick(logger);
  }, TICK_INTERVAL_MS);
  // 不阻止进程退出
  timer.unref?.();
  logger.info({ intervalMs: TICK_INTERVAL_MS }, 'Scheduler started');
}

/** 停止调度器（测试与优雅退出使用） */
export function stopScheduler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
