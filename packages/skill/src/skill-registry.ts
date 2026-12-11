// src/skill/skill-registry.ts
import type {Skill, SkillSearchResult} from './types.js';
import type {SkillLoader} from './skill-loader.js';

/** 单个 loader 的解析状态 */
interface LoaderEntry {
  /** 加载器本身 */
  loader: SkillLoader;
  /** 最近一次成功加载的快照 */
  snapshot: Skill[];
  /** 静态 loader 是否已完成首次加载 */
  loaded: boolean;
  /** 进行中的加载任务（同一 tick 内并发访问共用） */
  inflight?: Promise<void>;
}

/**
 * Skill 注册表。
 *
 * 来源分两层：
 * - **基础集**：构造时传入的静态 Skill（Agent 绑定的技能）；
 * - **加载器集**：`SkillLoader[]`，按 {@link SkillLoader.dynamic} 决定缓存策略——
 *   `dynamic: true` 每次访问重新执行（运行期可能变化的来源，如 Agent 个人技能目录），
 *   `dynamic: false` 首次执行后缓存复用。
 *
 * 合并规则：基础集 → 各 loader 按声明顺序，后者覆盖前者同名技能。
 * 动态 loader 每次刷新都整体替换自己的快照，因此被删除的技能会真正消失，且不影响其它来源。
 */
export class SkillRegistry {
  /** 基础集（静态技能） */
  private skills: Map<string, Skill> = new Map();
  /** 加载器及其解析状态 */
  private entries: LoaderEntry[];

  /**
   * @param skills - 静态 Skill 列表
   * @param loaders - 加载器（单个或数组）；不传时注册表只含基础集
   */
  constructor(skills: Skill[], loaders: SkillLoader | SkillLoader[] = []) {
    this.registerAll(skills);
    const list = Array.isArray(loaders) ? loaders : [loaders];
    this.entries = list.map((loader) => ({loader, snapshot: [], loaded: false}));
  }

  /**
   * 复制一个独立注册表（基础集各存一份，loader 状态共享）并追加 `extraLoaders`。
   *
   * 用于「以现有集合为起点、追加属于自己作用域的加载器」，例如每个 Agent 在容器级技能之上
   * 挂自己的个人技能目录：追加的 loader 只在该副本里生效，已加载过的 loader（含共享快照）不重跑。
   *
   * @param extraLoaders - 追加的加载器（单个或数组），排在已有 loader 之后（同名优先覆盖）
   * @returns 新的注册表
   */
  clone(extraLoaders: SkillLoader | SkillLoader[] = []): SkillRegistry {
    const copy = new SkillRegistry([]);
    copy.skills = new Map(this.skills);
    copy.entries = [
      ...this.entries,
      ...(Array.isArray(extraLoaders) ? extraLoaders : [extraLoaders]).map((loader) => ({
        loader,
        snapshot: [],
        loaded: false,
      })),
    ];
    return copy;
  }

  /**
   * 直接注册 Skill 实例（数组/内联 Skill），写入基础集。
   * @param skills - 待注册的 Skill 列表
   */
  registerAll(skills: Skill[]): void {
    for (const skill of skills) {
      this.skills.set(skill.name, skill);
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

  /** 解析全部 loader（并发执行，各自缓存策略独立） */
  private async resolveAll(): Promise<void> {
    await Promise.all(this.entries.map((entry) => this.resolveLoader(entry)));
  }

  /**
   * 按名称查找 Skill（loader 快照优先于基础集，后声明的 loader 优先）。
   * @param name - Skill 名称
   * @returns 匹配的 Skill，未找到则返回 undefined
   */
  async get(name: string): Promise<Skill | undefined> {
    await this.resolveAll();
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const found = this.entries[i].snapshot.find((skill) => skill.name === name);
      if (found) return found;
    }
    return this.skills.get(name);
  }

  /**
   * 列出所有可用 Skill（基础集 + 各 loader 快照，同名后者覆盖）。
   * @returns Skill 列表（基础集顺序在前，loader 技能按声明顺序追加）
   */
  async listAll(): Promise<Skill[]> {
    await this.resolveAll();
    const merged = new Map(this.skills);
    for (const entry of this.entries) {
      for (const skill of entry.snapshot) merged.set(skill.name, skill);
    }
    return Array.from(merged.values());
  }

  /**
   * 简单关键词搜索 — 匹配 name、description 和 instructions 字段。
   * @param query - 搜索关键词
   * @param limit - 最大返回结果数，默认 10
   * @returns 按相关度评分排序的搜索结果列表
   */
  async search(query: string, limit = 10): Promise<SkillSearchResult[]> {
    const q = query.toLowerCase();
    const results: SkillSearchResult[] = [];
    for (const skill of await this.listAll()) {
      let score = 0;
      if (skill.name.toLowerCase().includes(q)) score += 10;
      if (skill.description.toLowerCase().includes(q)) score += 5;
      if (skill.instructions.toLowerCase().includes(q)) score += 1;
      if (score > 0) {
        results.push({ name: skill.name, description: skill.description, score });
      }
    }
    results.sort((a, b) => b.score - a.score);
    return results.slice(0, limit);
  }
}