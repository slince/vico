// @vico/tool - ToolRegistry：以工具名为键的工具集合，供处理器增删改查

import type { Tool } from './types.js';
import type { ToolLoader } from './tool-loader.js';

/** 单个 loader 的解析状态 */
interface LoaderEntry {
  /** 加载器本身 */
  loader: ToolLoader;
  /** 最近一次成功加载的快照 */
  snapshot: Tool[];
  /** 静态 loader 是否已完成首次加载 */
  loaded: boolean;
  /** 进行中的加载任务（同一 turn 内并发访问共用） */
  inflight?: Promise<void>;
}

/**
 * 工具注册表 — 以 `tool.name` 为键管理工具集合。
 *
 * 来源分两层（与 `@vico/skill` 的 `SkillRegistry` 同构）：
 * - **基础集**：构造时传入的静态工具（Agent 装配的工具）；处理器可 {@link add} / {@link delete} 增删；
 * - **加载器集**：`ToolLoader[]`，按 {@link ToolLoader.dynamic} 决定刷新策略——
 *   `dynamic: true` 每个 turn 重新执行（运行期可能变化的来源），`dynamic: false` 首次解析后缓存。
 *
 * 合并规则：基础集 → 各 loader 按声明顺序，后者覆盖前者同名工具。
 * 动态 loader 每次刷新都整体替换自己的快照，因此被移除的工具会真正消失，且不影响其它来源。
 *
 * 刷新时机：与 SkillRegistry 不同，读取方法保持同步，由引擎在 turn 起始调用 {@link resolve}
 * 一次性解析全部 loader —— 一个 turn 内模型看到的工具、审批判定、执行查找必须来自同一快照。
 *
 * 由于 Agent 长期持有同一个注册表，而处理器的 {@link add} / {@link delete} 只应作用于单轮，
 * 引擎每轮用 {@link fork} 派生视图：基础集与 loader 状态共享（静态 loader 全局只跑一次、
 * 动态 loader 全 agent 共用最新快照），视图独立（单轮增删不外泄到下一轮）。
 */
export class ToolRegistry {
  /** 基础集（静态工具），用于 loader 刷新后重建视图；fork 时被子视图共享 */
  private base = new Map<string, Tool>();
  /** 当前视图（基础集 + 各 loader 快照，同名后者覆盖） */
  private view = new Map<string, Tool>();
  /** 加载器及其解析状态；fork 时被子视图共享 */
  private entries: LoaderEntry[];

  /**
   * @param tools - 静态 Tool 列表
   * @param loaders - 加载器（单个或数组）；不传时注册表只含基础集
   */
  constructor(tools: Tool[] = [], loaders: ToolLoader | ToolLoader[] = []) {
    for (const tool of tools) {
      this.base.set(tool.name, tool);
    }
    const list = Array.isArray(loaders) ? loaders : [loaders];
    this.entries = list.map((loader) => ({ loader, snapshot: [], loaded: false }));
    this.rebuild();
  }

  /**
   * 派生一个视图隔离的副本（供引擎按 turn 使用）。
   *
   * 基础集与 loader 状态共享：`registerAll` 后续新增的工具、动态 loader 刷新的快照，
   * 对已派生的视图同样生效。视图独立：对副本 {@link add} / {@link delete} 不影响父注册表，
   * 因此处理器在单轮内做的增删不会泄漏到下一轮。
   *
   * @returns 新的注册表视图
   */
  fork(): ToolRegistry {
    const child = new ToolRegistry();
    child.base = this.base;
    child.entries = this.entries;
    child.view = new Map(this.view);
    return child;
  }

  /**
   * 复制一个独立注册表（基础集与视图各存一份，loader 状态共享）。
   *
   * 与 {@link fork} 的区别：fork 用于「同一 Agent 的单轮视图」，基础集仍指回父注册表；
   * clone 用于「以现有集合为起点、追加属于自己作用域的工具而不回写父注册表」，
   * 例如每个 Agent 在容器级工具集之上追加各自的 skill 工具。
   *
   * @param extraLoaders - 仅属于副本的追加加载器（父注册表的 `entries` 数组不被修改，
   *   因此环境级注册表不会看到这些加载器）
   * @returns 新的注册表（loader 仍按各自 dynamic 策略刷新）
   */
  clone(extraLoaders: ToolLoader | ToolLoader[] = []): ToolRegistry {
    const copy = new ToolRegistry();
    copy.base = new Map(this.base);
    const extra = Array.isArray(extraLoaders) ? extraLoaders : [extraLoaders];
    copy.entries =
      extra.length > 0
        ? [...this.entries, ...extra.map((loader) => ({ loader, snapshot: [], loaded: false }))]
        : this.entries;
    copy.view = new Map(this.view);
    return copy;
  }

  /**
   * 直接注册工具实例（数组/内联 Tool），写入基础集。
   *
   * @param tools - 待注册的工具列表
   */
  registerAll(tools: Tool[]): void {
    for (const tool of tools) {
      this.base.set(tool.name, tool);
      this.view.set(tool.name, tool);
    }
  }

  /**
   * 解析单个 loader。
   *
   * 静态 loader 只执行一次；动态 loader 每次调用都执行，并整体替换自身快照。
   * 加载失败时保留上一次成功的快照（首次失败视作空），不向上抛错。
   *
   * @param entry - loader 状态条目
   */
  private async resolveLoader(entry: LoaderEntry): Promise<void> {
    const shouldRun = entry.loader.dynamic === true || !entry.loaded;
    if (!shouldRun) return;
    if (entry.inflight) return entry.inflight;

    const task = (async () => {
      try {
        entry.snapshot = await entry.loader();
        entry.loaded = true;
      } catch {
        /* 动态来源不可用时沿用旧快照；静态来源首次失败视作空集 */
      }
    })();

    entry.inflight = task;
    try {
      await task;
    } finally {
      if (entry.inflight === task) entry.inflight = undefined;
    }
  }

  /**
   * 解析全部 loader 并重建视图（并发执行，各自缓存策略独立）。
   *
   * 由引擎在 turn 起始调用一次；重复调用时静态 loader 不会重跑，动态 loader 会刷新。
   *
   * @returns 解析完成后的工具总数
   */
  async resolve(): Promise<number> {
    await Promise.all(this.entries.map((entry) => this.resolveLoader(entry)));
    this.rebuild();
    return this.view.size;
  }

  /** 按「基础集 → 各 loader 声明顺序」重建视图（同名后者覆盖） */
  private rebuild(): void {
    const merged = new Map(this.base);
    for (const entry of this.entries) {
      for (const tool of entry.snapshot) merged.set(tool.name, tool);
    }
    this.view = merged;
  }

  /**
   * 添加一个工具；同名工具会被覆盖。
   *
   * @param tool - 待添加的工具
   */
  add(tool: Tool): void {
    this.view.set(tool.name, tool);
  }

  /**
   * 按名称取回工具。
   *
   * @param name - 工具名
   * @returns 对应工具，不存在时返回 undefined
   */
  get(name: string): Tool | undefined {
    return this.view.get(name);
  }

  /**
   * 判断工具是否存在。
   *
   * @param name - 工具名
   * @returns 是否存在
   */
  has(name: string): boolean {
    return this.view.has(name);
  }

  /**
   * 移除一个工具（仅影响本 turn 视图；下一次 {@link resolve} 会按 loader 快照重建）。
   *
   * @param name - 工具名
   * @returns 是否实际移除了工具
   */
  delete(name: string): boolean {
    return this.view.delete(name);
  }

  /**
   * 清空当前视图（基础集与 loader 快照保留，下一次 {@link resolve} 会重建）。
   */
  clear(): void {
    this.view.clear();
  }

  /**
   * 还原为 Tool[]（按「基础集 → loader 声明顺序」，同名覆盖，供 toToolSet 使用）。
   *
   * @returns 工具数组
   */
  list(): Tool[] {
    return [...this.view.values()];
  }

  /** 当前工具数量 */
  get size(): number {
    return this.view.size;
  }
}
