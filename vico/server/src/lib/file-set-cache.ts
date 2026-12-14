/**
 * FileSetCache — 一组文件的缓存容器，每个文件一个 {@link CachedFile}。
 *
 * 负责「目录枚举 → 文件对象生命周期」这一层：
 * - 新出现的文件创建缓存对象；
 * - 已消失的文件回收缓存对象（避免长跑进程里积累失效对象）；
 * - 并发校验所有成员，未变化的文件直接复用上次解析结果。
 *
 * 文件内容的缓存与失效由 {@link CachedFile} 自己负责，这里只管集合。
 *
 * @example
 * ```ts
 * const cache = new FileSetCache<Skill>({
 *   list: async (dir, fs) => skillMarkdownPaths(dir, fs),
 *   load: (path, _stat) => loadSkillFromDir(dirname(path), fs),
 * });
 * const skills = await cache.collect(dir, fs);   // Map<path, Skill>
 * ```
 */
import type { Filesystem } from '@vico/fs';
import { CachedFile } from './cached-file.js';

/** 单个文件的解析函数（已传入 stat 结果，无需重复 stat） */
export type FileLoader<T> = (
  path: string,
  stat: Awaited<ReturnType<Filesystem['stat']>>,
  fs: Filesystem,
) => Promise<T | null>;

/** 构造文件集合所需的策略 */
export interface FileSetCacheOptions<T> {
  /** 枚举目录下参与缓存的文件路径（通常由一次 readDir 得出；允许包含不存在的路径） */
  list: (dir: string, fs: Filesystem) => Promise<string[]>;
  /** 单文件的读 + 解析 */
  load: FileLoader<T>;
}

export class FileSetCache<T> {
  private readonly entries = new Map<string, CachedFile<T>>();

  constructor(private readonly opts: FileSetCacheOptions<T>) {}

  /**
   * 枚举目录下的成员并校验，返回 `路径 → 解析结果`。
   *
   * 不存在的文件不出现在结果里；该目录下已消失的文件其缓存对象会被回收，
   * 其它目录的缓存对象不受影响。
   *
   * @param dir - 目录绝对路径
   * @param fs - 文件系统实现
   * @returns 路径到解析结果的映射（保持 `list` 的顺序）
   */
  async collect(dir: string, fs: Filesystem): Promise<Map<string, T>> {
    return this.collectPaths(dir, await this.opts.list(dir, fs), fs);
  }

  /**
   * 对已知路径集合做校验，不做目录枚举。
   *
   * 适合调用方已经 readDir 过、只关心其中部分文件的场景，避免重复枚举。
   *
   * @param dir - 这些路径所属的目录，仅用于界定回收范围（不会删除其它目录的缓存）
   * @param paths - 候选文件绝对路径
   * @param fs - 文件系统实现
   * @returns 路径到解析结果的映射（保持入参顺序）
   */
  async collectPaths(dir: string, paths: string[], fs: Filesystem): Promise<Map<string, T>> {
    const alive = new Set(paths);
    this.prune(dir, alive);

    const settled = await Promise.all(
      paths.map(async (path) => {
        let entry = this.entries.get(path);
        if (!entry) {
          const load = this.opts.load;
          entry = new CachedFile<T>(path, fs, (p, stat) => load(p, stat, fs));
          this.entries.set(path, entry);
        }
        const value = await entry.get();
        return value === null ? null : ([path, value] as const);
      }),
    );

    const result = new Map<string, T>();
    for (const item of settled) {
      if (item) result.set(item[0], item[1]);
    }
    return result;
  }

  /**
   * 回收目录下已消失的文件对象，其它目录不动。
   *
   * @param dir - 目录绝对路径
   * @param alive - 当前仍存在的路径集合
   */
  private prune(dir: string, alive: Set<string>): void {
    const prefix = dir.endsWith('/') ? dir : `${dir}/`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix) && !alive.has(key)) this.entries.delete(key);
    }
  }

  /** 清空全部文件缓存 */
  clear(): void {
    this.entries.clear();
  }

  /**
   * 清理某个目录段下的全部文件缓存。
   *
   * 注意缓存键是文件路径，因此匹配的是「路径中包含该目录段」，而不是后缀 —
   * 传 `/agent-1/skills` 会清掉 `/…/agent-1/skills/skill-a/SKILL.md`。
   *
   * @param dirSuffix - 目录段（如 `/agent-1/skills`）
   */
  clearBySuffix(dirSuffix: string): void {
    const needle = dirSuffix.endsWith('/') ? dirSuffix : `${dirSuffix}/`;
    for (const key of this.entries.keys()) {
      if (key.includes(needle)) this.entries.delete(key);
    }
  }

  /** 当前持有的文件对象数量（观测与测试用） */
  get size(): number {
    return this.entries.size;
  }
}