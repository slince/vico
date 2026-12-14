/**
 * CachedFile — 单文件粒度的签名缓存，缓存的是「解析后的结果」而不是原始文本。
 *
 * 与目录级缓存的区别：签名作用域降到一个文件，任一个文件变化只重读重解析它自己，
 * 同目录下其它文件的对象原样保留。
 *
 * 用法：把「读 + 解析」交给 `load`，调用方只管 `get()`。
 *
 * @example
 * ```ts
 * const file = new CachedFile(path, fs, (p) => loadSkillFromDir(dirname(p), fs));
 * const skill = await file.get();   // 未变化时直接返回上次解析出的对象
 * ```
 *
 * 签名仍是弱验证器（mtime + size）：同一毫秒内、且写入前后字节数相同的修改不会被察觉。
 */
import type { Filesystem } from '@vico/fs';

/** 单个文件的缓存条目 */
interface CacheEntry<T> {
  /** 文件签名（mtime + size） */
  signature: string;
  /** 上次解析结果 */
  value: T;
}

export class CachedFile<T> {
  private cached?: CacheEntry<T>;
  /** 同一对象上的并发 get 合并为一次，避免重复 stat 与重复解析 */
  private inflight?: Promise<T | null>;

  /**
   * @param path - 文件绝对路径
   * @param fs - 文件系统实现
   * @param load - 读并解析该文件；已拿到 stat 结果，无需再 stat 一次；
   *               返回 `null` 表示「无有效内容」（不缓存，下次重试）
   */
  constructor(
    readonly path: string,
    private readonly fs: Filesystem,
    private readonly load: (path: string, stat: Awaited<ReturnType<Filesystem['stat']>>) => Promise<T | null>,
  ) {}

  /**
   * 取解析结果。
   *
   * - 文件不存在或不是普通文件时返回 `null`，并丢弃旧缓存；
   * - 签名与上次一致时直接返回缓存值，不调 `load`；
   * - 同一对象上的并发调用共享同一次刷新。
   *
   * @returns 解析结果，无内容时为 `null`
   */
  async get(): Promise<T | null> {
    if (this.inflight) return this.inflight;

    const promise = this.refresh();
    this.inflight = promise;
    try {
      return await promise;
    } finally {
      if (this.inflight === promise) this.inflight = undefined;
    }
  }

  /** 丢弃缓存，下次 `get()` 必然重新解析 */
  invalidate(): void {
    this.cached = undefined;
  }

  /**
   * 校验签名并按需重新解析。
   *
   * @returns 解析结果，文件不可用时为 `null`
   */
  private async refresh(): Promise<T | null> {
    let signature: string;
    let stat: Awaited<ReturnType<Filesystem['stat']>>;

    try {
      stat = await this.fs.stat(this.path);
    } catch {
      this.cached = undefined;
      return null;
    }

    if (!stat.isFile) {
      this.cached = undefined;
      return null;
    }

    signature = `${stat.mtimeMs}:${stat.size}`;
    if (this.cached && this.cached.signature === signature) return this.cached.value;

    const value = await this.load(this.path, stat);
    // load 返回 null 说明内容不可用，不缓存，让下次有机会重试
    this.cached = value === null ? undefined : { signature, value };
    return value;
  }
}