/**
 * 运行中的 run 注册表 —— 把「一次 run 的生命周期」从 HTTP 连接上解耦出来。
 *
 * 背景：`/api/v1/chat` 的 SSE 连接断开（切会话、刷新、代理抖动、移动端切后台）
 * 不代表用户想停止这次执行。因此 run 的中断信号不再直接取 `c.req.raw.signal`，
 * 而是由本注册表持有 AbortController：
 * - 只有 `POST /api/v1/runs/:runId/cancel`（前端显式点停止）才会 abort；
 * - run 正常结束后由 `release()` 回收，避免 Map 泄漏。
 *
 * 说明：这是「前端保活」方案的配套件 —— 服务端不再因为一次断连就杀掉整轮对话，
 * 断连期间产生的内容仍会照常落库，前端回来时按历史接口读回。
 */
/** 单个 run 的运行态 */
export interface RunEntry {
  /** 中断控制器：只有显式取消才会 abort */
  controller: globalThis.AbortController;
  /** 归属用户，取消时校验，避免跨用户打断他人 run */
  userId?: string;
  /** run 开始时间，供排查悬挂 run */
  startedAt: number;
}

/** runId → 运行态 */
const runs = new Map<string, RunEntry>();

/**
 * 注册一个 run，返回其独占的中断控制器。
 *
 * @param runId - 客户端下发的 run 标识（缺失时调用方应自行生成）
 * @param userId - 归属用户
 * @returns 中断控制器
 */
export function registerRun(runId: string, userId?: string): globalThis.AbortController {
  // 同一 runId 重复注册（客户端重试）时先回收旧的，避免悬挂
  runs.get(runId)?.controller.abort();
  const controller = new AbortController();
  runs.set(runId, {controller, userId, startedAt: Date.now()});
  return controller;
}

/**
 * run 结束（正常/失败/被取消）后回收注册项。
 *
 * @param runId - run 标识
 */
export function releaseRun(runId: string): void {
  runs.delete(runId);
}

/**
 * 取消一个 run：仅归属用户可取消。
 *
 * @param runId - run 标识
 * @param userId - 请求方用户
 * @returns 是否命中并已发出中断
 */
export function cancelRun(runId: string, userId?: string): boolean {
  const entry = runs.get(runId);
  if (!entry) return false;
  if (entry.userId && entry.userId !== userId) return false;
  entry.controller.abort();
  return true;
}

/** 当前运行中的 run 数量（可观测性用） */
export function runningCount(): number {
  return runs.size;
}