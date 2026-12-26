// @vico/fs-remote - 远程文件系统：把 Filesystem 的 8 个方法映射到 wire 调用

import { Filesystem } from '@vico/fs';
import type { DirEntry, FileStat } from '@vico/fs';
import { fromBase64, toBase64, WIRE_METHODS, WireRpcError } from '@vico/wire';
import type { FsDirEntry, FsStat, WireChannel } from '@vico/wire';

/** 默认单文件上限：8MB。 */
const DEFAULT_MAX_FILE_BYTES = 8 * 1024 * 1024;

/** 构造参数。 */
export interface RemoteFilesystemOptions {
  /** 已握手的通道（指向目标执行环境） */
  channel: WireChannel;
  /** 单文件读写字节上限，缺省 8MB；超限直接报错而不是静默截断 */
  maxFileBytes?: number;
  /**
   * 路径映射。
   *
   * 上层工具的路径来自会话 workspace，是本机绝对路径；落到远端机器时需要换算成
   * 执行侧的路径（通常是远端 `workspaceRoot` 下的同一相对位置）。
   */
  mapPath?: (path: string) => string;
}

/**
 * 远程文件系统。
 *
 * 实现 `@vico/fs` 的 `Filesystem` 端口，把 8 个方法逐一套上 wire 调用，因此
 * `fs-tool` 等上层工具完全不用知道自己面对的是本地磁盘还是另一台机器。
 *
 * 设计约束：
 *
 * - **路径由调用方映射**（可选 `mapPath`），默认原样传递。越界由执行侧的
 *   工作区白名单拒绝（返回 `OUTSIDE_WORKSPACE`）。
 * - **二进制走 base64**，并有体积上限：大文件应该走对象存储中转，而不是硬塞进
 *   RPC 消息里把两端内存打满。
 * - **错误码对齐**：`NOT_FOUND` 映射成带 `ENOENT` 的普通 Error，让既有调用方的
 *   `try/catch` 与 `exists()` 语义保持一致。
 */
export class RemoteFilesystem extends Filesystem {
  private readonly channel: WireChannel;

  private readonly maxFileBytes: number;

  private readonly mapPath: (path: string) => string;

  constructor(options: RemoteFilesystemOptions) {
    super();
    this.channel = options.channel;
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.mapPath = options.mapPath ?? ((path) => path);
  }

  /**
   * 把本机路径换算成执行侧路径。
   *
   * @param path - 本机路径
   * @returns 执行侧路径
   */
  private map(path: string): string {
    return this.mapPath(path);
  }

  /** 读文件二进制内容。 */
  async readFile(path: string): Promise<Uint8Array> {
    const result = await this.call<{ dataBase64: string }>(WIRE_METHODS.fsReadFile, { path: this.map(path) });
    const data = fromBase64(result.dataBase64);
    this.assertSize(path, data.byteLength);
    return data;
  }

  /** 读文件 UTF-8 文本内容。 */
  async readTextFile(path: string): Promise<string> {
    const result = await this.call<{ text: string }>(WIRE_METHODS.fsReadText, { path: this.map(path) });
    return result.text;
  }

  /** 写文件（文本或二进制）。 */
  async writeFile(path: string, data: string | Uint8Array): Promise<void> {
    const params =
      typeof data === 'string'
        ? { path: this.map(path), text: data }
        : (() => {
            this.assertSize(path, data.byteLength);
            return { path: this.map(path), dataBase64: toBase64(data) };
          })();

    await this.call(WIRE_METHODS.fsWriteFile, params);
  }

  /** 列目录。 */
  async readDir(path: string): Promise<DirEntry[]> {
    const result = await this.call<{ entries: FsDirEntry[] }>(WIRE_METHODS.fsReadDir, { path: this.map(path) });
    return result.entries.map((entry) => ({
      name: entry.name,
      isFile: entry.isFile,
      isDirectory: entry.isDirectory,
      isSymbolicLink: entry.isSymbolicLink,
    }));
  }

  /** 建目录。 */
  async mkdir(path: string, options?: { recursive?: boolean }): Promise<void> {
    await this.call(WIRE_METHODS.fsMkdir, {
      path: this.map(path),
      recursive: options?.recursive ?? false,
    });
  }

  /** 判断路径是否存在。 */
  async exists(path: string): Promise<boolean> {
    const result = await this.call<{ exists: boolean }>(WIRE_METHODS.fsExists, { path: this.map(path) });
    return result.exists;
  }

  /** 取路径元数据。 */
  async stat(path: string): Promise<FileStat> {
    const result = await this.call<{ stat: FsStat }>(WIRE_METHODS.fsStat, { path: this.map(path) });
    return {
      isFile: result.stat.isFile,
      isDirectory: result.stat.isDirectory,
      isSymbolicLink: result.stat.isSymbolicLink,
      size: result.stat.size,
      mtimeMs: result.stat.mtimeMs,
    };
  }

  /** 删除文件。 */
  async unlink(path: string): Promise<void> {
    await this.call(WIRE_METHODS.fsUnlink, { path: this.map(path) });
  }

  /**
   * 发起一次调用并归一化错误。
   *
   * @param method - 方法名
   * @param params - 参数
   * @returns 结果
   */
  private async call<T = void>(method: string, params: unknown): Promise<T> {
    try {
      return await this.channel.call<T>(method, params);
    } catch (error) {
      throw normalizeError(error);
    }
  }

  /**
   * 校验体积上限。
   *
   * 超限直接报错，不做截断：静默截断会写坏文件、读出错数据，比失败更难排查。
   *
   * @param path - 路径（仅用于错误消息）
   * @param bytes - 字节数
   */
  private assertSize(path: string, bytes: number): void {
    if (bytes > this.maxFileBytes) {
      const error = new Error(
        `file too large for remote transfer: ${path} (${bytes} bytes > ${this.maxFileBytes} bytes)`,
      );
      (error as NodeJS.ErrnoException).code = 'EFBIG';
      throw error;
    }
  }
}

/**
 * 把 wire 错误映射成 Node 风格的错误。
 *
 * `NOT_FOUND` 映射为 `ENOENT`：本地实现的 `readFile` / `stat` 抛的就是这个，
 * 上层（含模型通过工具感知到的错误文案）不需要区分本地还是远程。
 *
 * @param error - 捕获到的异常
 * @returns 归一化后的错误
 */
function normalizeError(error: unknown): Error {
  if (error instanceof WireRpcError && error.code === 'NOT_FOUND') {
    const notFound = new Error(error.message);
    (notFound as NodeJS.ErrnoException).code = 'ENOENT';
    return notFound;
  }
  return error instanceof Error ? error : new Error(String(error));
}
