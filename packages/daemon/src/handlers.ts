// @vico/daemon - 执行侧方法处理器：把 wire 调用落到本机的 bash 与文件系统

import { parseCommand } from '@vico/bash';
import { localFilesystem } from '@vico/fs';
import type { Filesystem } from '@vico/fs';
import { fromBase64, toBase64, WIRE_METHODS, WireRpcError } from '@vico/wire';
import type {
  BashCancelParams,
  BashExecParams,
  BashExecResult,
  FsWriteFileParams,
  WireHandler,
} from '@vico/wire';

import { ProcessRunner } from './runner.js';
import type { PathWhitelist } from './whitelist.js';

/** 构造执行侧处理器的参数。 */
export interface ExecHandlerOptions {
  /** 路径白名单，所有 cwd 与文件路径都要过一遍 */
  whitelist: PathWhitelist;
  /** 指令未指定 cwd 时的缺省工作目录（应为白名单根之一） */
  workspaceRoot: string;
  /** 默认命令超时，缺省 120s，与 `@vico/bash` 一致 */
  defaultTimeoutMs?: number;
  /**
   * 是否允许调用方自带环境变量。
   *
   * 缺省 `false`：daemon 跑在用户本人的机器上，允许对方注入任意环境变量等于
   * 把 `LD_PRELOAD`、`PATH` 这类东西一并交出去。需要时再显式打开。
   */
  allowEnv?: boolean;
  /** 文件系统实现，缺省用进程级 `localFilesystem` */
  fs?: Filesystem;
  /** 自定义进程运行器（测试注入用），缺省每个处理器表自带一个 */
  runner?: ProcessRunner;
}

/**
 * 构建 daemon 的方法处理器表。
 *
 * 每个处理器只做三件事：过白名单、调本机能力、把错误翻译成 wire 错误码。
 * 任何「猜测调用方意图」的逻辑都不放在这里——语义属于 master 侧。
 *
 * @param options - 处理器参数
 * @returns `method → handler` 映射，可直接交给 {@link connectWire}
 */
export function createExecHandlers(options: ExecHandlerOptions): Record<string, WireHandler> {
  const fs = options.fs ?? localFilesystem;
  const runner = options.runner ?? new ProcessRunner();
  const defaultTimeoutMs = options.defaultTimeoutMs ?? 120_000;

  return {
    [WIRE_METHODS.bashExec]: async (params, context): Promise<BashExecResult> => {
      const input = params as BashExecParams;
      const cwd = options.whitelist.resolve(input.cwd ?? options.workspaceRoot);

      // 用 parseCommand 只取「命令是否合法/超时默认值」的一致性，真正派发交给
      // ProcessRunner——它持有 spawn 句柄，才能在收到 cancel 时真的把进程停掉
      const command = parseCommand(input.cmd, {
        cwd,
        timeout: input.timeoutMs ?? defaultTimeoutMs,
        ...(options.allowEnv ? { env: input.env } : {}),
      });

      // 调用 id 复用 wire 的请求 id：cancel 只需要带同一个 id 就能命中
      const result = await runner.run(context.id, {
        cmd: command.raw,
        cwd,
        timeoutMs: command.timeout,
        ...(command.env ? { env: command.env } : {}),
      });

      return {
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        ...(result.timedOut ? { timedOut: true } : {}),
        ...(result.cancelled ? { cancelled: true } : {}),
      };
    },

    [WIRE_METHODS.bashCancel]: async (params) => {
      const { id } = params as BashCancelParams;
      // 找不到目标不是错误：命令可能刚好跑完，取消是尽力而为的请求
      return { ok: runner.cancel(id) };
    },

    [WIRE_METHODS.fsReadFile]: async (params) => {
      const path = options.whitelist.resolve((params as { path: string }).path);
      const data = await mapFsError(() => fs.readFile(path));
      return { dataBase64: toBase64(data) };
    },

    [WIRE_METHODS.fsReadText]: async (params) => {
      const path = options.whitelist.resolve((params as { path: string }).path);
      return { text: await mapFsError(() => fs.readTextFile(path)) };
    },

    [WIRE_METHODS.fsWriteFile]: async (params) => {
      const input = params as FsWriteFileParams;
      const path = options.whitelist.resolve(input.path);
      const data =
        input.dataBase64 !== undefined ? fromBase64(input.dataBase64) : (input.text ?? '');

      await mapFsError(() => fs.writeFile(path, data));
      return { ok: true };
    },

    [WIRE_METHODS.fsReadDir]: async (params) => {
      const path = options.whitelist.resolve((params as { path: string }).path);
      const entries = await mapFsError(() => fs.readDir(path));
      return { entries };
    },

    [WIRE_METHODS.fsMkdir]: async (params) => {
      const input = params as { path: string; recursive?: boolean };
      const path = options.whitelist.resolve(input.path);
      await mapFsError(() => fs.mkdir(path, { recursive: input.recursive ?? false }));
      return { ok: true };
    },

    [WIRE_METHODS.fsExists]: async (params) => {
      const path = options.whitelist.resolve((params as { path: string }).path);
      return { exists: await mapFsError(() => fs.exists(path)) };
    },

    [WIRE_METHODS.fsStat]: async (params) => {
      const path = options.whitelist.resolve((params as { path: string }).path);
      return { stat: await mapFsError(() => fs.stat(path)) };
    },

    [WIRE_METHODS.fsUnlink]: async (params) => {
      const path = options.whitelist.resolve((params as { path: string }).path);
      await mapFsError(() => fs.unlink(path));
      return { ok: true };
    },
  };
}

/**
 * 把 Node 文件系统错误翻译成 wire 错误码。
 *
 * 只翻译上层能区分处理的：不存在 → `NOT_FOUND`、权限不足 → `PERMISSION_DENIED`。
 * 其余保持原样，由 `WireChannel` 兜底成 `INTERNAL`——不替调用方编造原因。
 *
 * @param run - 待执行的文件操作
 * @returns 操作结果
 */
async function mapFsError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const message = error instanceof Error ? error.message : String(error);

    if (code === 'ENOENT') throw new WireRpcError({ code: 'NOT_FOUND', message });
    if (code === 'EACCES' || code === 'EPERM') {
      throw new WireRpcError({ code: 'PERMISSION_DENIED', message });
    }

    throw error;
  }
}
