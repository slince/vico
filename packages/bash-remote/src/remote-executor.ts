// @vico/bash-remote - 远程命令执行器：把 Command 通过 wire 发到执行侧

import type { Command, CommandExecutor, CommandResult } from '@vico/bash';
import { WireRpcError, WIRE_METHODS } from '@vico/wire';
import type { BashExecParams, BashExecResult, WireChannel } from '@vico/wire';

import { truncateOutput } from './truncate.js';

/** 默认单路输出上限：1MB。 */
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;

/** 网络与调度宽限：RPC 超时比命令自身超时略长，避免把「命令刚超时」误判成「RPC 超时」。 */
const RPC_GRACE_MS = 5_000;

/** 构造参数。 */
export interface RemoteCommandExecutorOptions {
  /** 已握手的通道（指向目标执行环境） */
  channel: WireChannel;
  /** 单路输出（stdout / stderr 各计）字节上限，缺省 1MB */
  maxOutputBytes?: number;
  /**
   * 重映射工作目录。
   *
   * 工具的 `cwd` 来自会话 workspace，是本机路径；落到远端机器时该路径通常不存在，
   * 由调用方按「本机 workspace → 远端 workspaceRoot」换算后传进来。
   */
  remapCwd?: (cwd: string | undefined) => string | undefined;
}

/**
 * 远程命令执行器。
 *
 * 消费 `@vico/bash` 的 `CommandExecutor` 端口，把命令经 wire 发到执行侧，把结果还原成
 * `CommandResult`。这样策略层（`withPolicy`）与上层工具完全感知不到「本地 / 远程」的差别。
 *
 * 两点与本地实现的差异：
 *
 * - **输出截断**：远程一次性返回，大输出必须先截断，否则会把整个日志塞进模型上下文。
 *   截断在调用侧做，执行侧只负责返回原始结果与溢出文件路径。
 * - **错误映射**：执行侧的超时 / 拦截 / 取消映射回 `CommandResult` 的 `timedOut` /
 *   `blocked` 语义，其余错误照常抛出——不要把一个网络故障伪装成「命令执行失败」。
 */
export class RemoteCommandExecutor implements CommandExecutor {
  private readonly channel: WireChannel;

  private readonly maxOutputBytes: number;

  private readonly remapCwd: (cwd: string | undefined) => string | undefined;

  constructor(options: RemoteCommandExecutorOptions) {
    this.channel = options.channel;
    this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    this.remapCwd = options.remapCwd ?? ((cwd) => cwd);
  }

  /**
   * 在远程执行一条命令。
   *
   * @param command - 待执行的命令（来自 `parseCommand`）
   * @param options.signal - 中断信号；触发时向执行侧发 `bash.cancel`，等它返回中断结果
   * @returns 执行结果
   */
  async execute(command: Command, options?: { signal?: AbortSignal }): Promise<CommandResult> {
    const cwd = this.remapCwd(command.cwd);
    const params: BashExecParams = {
      cmd: command.raw,
      ...(cwd ? { cwd } : {}),
      ...(command.env ? { env: command.env } : {}),
      timeoutMs: command.timeout,
    };

    const signal = options?.signal;
    // 已经中断的请求不必再发出去执行
    if (signal?.aborted) {
      return { stdout: '', stderr: 'cancelled before start', exitCode: null, durationMs: 0, cancelled: true };
    }

    let requestId: string | undefined;
    // abort 时才发 cancel：目标可能刚好结束，失败不值得覆盖原结果
    const onAbort = (): void => {
      if (!requestId) return;
      void this.channel.call(WIRE_METHODS.bashCancel, { id: requestId }).catch(() => undefined);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    let result: BashExecResult;
    try {
      result = await this.channel.call<BashExecResult>(WIRE_METHODS.bashExec, params, {
        timeoutMs: command.timeout + RPC_GRACE_MS,
        // 拿到 id 才能发 cancel：这条 id 就是执行侧 ProcessRunner 的键
        onRequestId: (id) => {
          requestId = id;
        },
      });
    } catch (error) {
      return mapRpcError(error);
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }

    const stdout = truncateOutput(result.stdout, this.maxOutputBytes);
    const stderr = truncateOutput(result.stderr, this.maxOutputBytes);

    return {
      stdout: stdout.text,
      stderr: stderr.text,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      ...(result.timedOut ? { timedOut: true } : {}),
      ...(result.cancelled ? { cancelled: true } : {}),
      ...(stdout.truncated || stderr.truncated ? { truncated: true } : {}),
    };
  }
}

/**
 * 把 wire 层错误映射成 `CommandResult` 语义。
 *
 * 只映射「执行侧明确表达的结果」（超时 / 拦截 / 取消），其余一律抛出：网络断连、
 * 环境离线这类问题不应该被伪装成命令失败，否则模型会去重试一条根本没跑过的命令。
 *
 * @param error - 捕获到的异常
 * @returns 映射后的结果
 */
function mapRpcError(error: unknown): CommandResult {
  if (error instanceof WireRpcError) {
    if (error.code === 'TIMEOUT') {
      return { stdout: '', stderr: error.message, exitCode: null, durationMs: 0, timedOut: true };
    }
    if (error.code === 'BLOCKED') {
      return {
        stdout: '',
        stderr: error.message,
        exitCode: null,
        durationMs: 0,
        blocked: true,
        blockReason: error.message,
      };
    }
    if (error.code === 'CANCELLED') {
      return { stdout: '', stderr: error.message, exitCode: null, durationMs: 0, cancelled: true };
    }
  }

  throw error;
}
