// @vico/daemon - 可取消的子进程执行器：持有 spawn 句柄，支持按调用 id 中断

import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';

/** SIGTERM 之后留给进程体面退出的时间，超时补 SIGKILL。 */
const KILL_GRACE_MS = 3_000;

/** 一次执行请求。 */
export interface RunRequest {
  /** 完整 shell 命令原文 */
  cmd: string;
  /** 已过白名单校验的工作目录 */
  cwd: string;
  /** 超时毫秒数 */
  timeoutMs: number;
  /** 附加环境变量（是否允许由上层决定） */
  env?: Record<string, string>;
}

/** 一次执行结果。 */
export interface RunOutcome {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  /** 被超时强杀 */
  timedOut?: boolean;
  /** 被 `cancel()` 主动中断 */
  cancelled?: boolean;
}

/** 在途进程记录。 */
interface Running {
  child: ChildProcess;
  /** 置位后 close 事件不再按「超时」解读 */
  cancelled: boolean;
  /** SIGKILL 补刀定时器 */
  killTimer?: NodeJS.Timeout;
}

/**
 * 可取消的子进程执行器。
 *
 * 为什么不用 `@vico/bash` 的 `LocalCommandExecutor`：它的 `spawn` 句柄留在方法
 * 内部，外部拿不到，命令跑起来就无法中断。要做到「点了停止就真停」，必须自己持有
 * 句柄，并区分「超时被杀」和「用户取消」——两者对模型是不同的事实。
 *
 * 键是 wire 的调用 id，由 `bash.exec` 的请求 id 直接复用，因此 `bash.cancel`
 * 只需要带同一个 id 就能找到目标进程，不必再维护一套映射协议。
 */
export class ProcessRunner {
  private readonly running = new Map<string, Running>();

  /** 当前在途进程数（诊断与测试用）。 */
  get size(): number {
    return this.running.size;
  }

  /**
   * 执行一条命令，直到退出、超时或被取消。
   *
   * @param id - 调用 id；同 id 重复执行会覆盖旧记录，正常流程不会发生
   * @param request - 执行请求
   * @returns 执行结果
   */
  async run(id: string, request: RunRequest): Promise<RunOutcome> {
    const startedAt = Date.now();

    const child = spawn('/bin/bash', ['-c', request.cmd], {
      cwd: request.cwd,
      timeout: request.timeoutMs,
      env: {
        ...process.env,
        HOME: process.env.HOME ?? '/root',
        ...request.env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const record: Running = { child, cancelled: false };
    this.running.set(id, record);

    let stdout = '';
    let stderr = '';

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    try {
      const [code, signal] = (await once(child, 'close')) as [number | null, NodeJS.Signals | null];

      return {
        stdout,
        stderr,
        exitCode: code,
        durationMs: Date.now() - startedAt,
        // 被 cancel 时 child 也是被信号终止的，必须先判 cancelled 再判 timedOut
        ...(record.cancelled ? { cancelled: true } : signal != null ? { timedOut: true } : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        stdout,
        stderr: stderr ? `${stderr}\nError: ${message}` : `Error: ${message}`,
        exitCode: 1,
        durationMs: Date.now() - startedAt,
        ...(record.cancelled ? { cancelled: true } : {}),
      };
    } finally {
      if (record.killTimer) clearTimeout(record.killTimer);
      this.running.delete(id);
    }
  }

  /**
   * 中断指定调用。
   *
   * @param id - `bash.exec` 的调用 id
   * @returns 是否命中在途进程
   */
  cancel(id: string): boolean {
    const record = this.running.get(id);
    if (!record) return false;

    record.cancelled = true;
    record.child.kill('SIGTERM');

    // 有的进程不理会 SIGTERM（或卡在不可中断的系统调用里），到点补刀
    record.killTimer = setTimeout(() => {
      if (!record.child.killed) record.child.kill('SIGKILL');
    }, KILL_GRACE_MS);
    record.killTimer.unref?.();

    return true;
  }

  /** 中断所有在途进程（daemon 退出时用）。 */
  cancelAll(): void {
    for (const id of [...this.running.keys()]) this.cancel(id);
  }
}
