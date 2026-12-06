// src/skill/skill-registry.ts
import type {Skill, SkillLoader} from './types.js';

/**
 * Skill 注册表。
 *
 * 支持两层来源：
 * - **基础集**：构造时传入的静态 Skill（Agent 绑定的技能）；
 * - **动态集**：可选的 {@link SkillLoader}，由 {@link refresh} 拉取，用于运行期可能变化的技能
 *   （如 Agent 个人主页 `~/vico/agents/{id}/skills` 下新增/删除的技能）。
 *
 * 查询时动态集优先于基础集（同名覆盖）；refresh 后动态集整体替换，因此被删除的技能会真正消失。
 */
export class SkillRegistry {
  private skills: Map<string, Skill> = new Map();
  /** 动态来源的最新快照（每次 refresh 整体替换） */
  private dynamic: Map<string, Skill> = new Map();

  /**
   * @param skills - 静态 Skill 列表
   * @param source - 可选的动态 Skill 来源；不传时 refresh 为空操作
   */
  constructor(skills: Skill[], private readonly source?: SkillLoader) {
    this.registerAll(skills);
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
   * 从动态来源重新拉取技能集。
   *
   * 未配置来源时为空操作；来源抛错时保留上一次结果，避免技能读取被存储异常打断。
   */
  async refresh(): Promise<void> {
    if (!this.source) return;
    try {
      const loaded = await this.source();
      this.dynamic = new Map(loaded.map((skill) => [skill.name, skill]));
    } catch {
      /* 动态来源不可用时沿用旧快照 */
    }
  }

  /**
   * 按名称查找 Skill（动态集优先）。
   * @param name - Skill 名称
   * @returns 匹配的 Skill，未找到则返回 undefined
   */
  get(name: string): Skill | undefined {
    return this.dynamic.get(name) ?? this.skills.get(name);
  }

  /**
   * 列出所有已注册的 Skill（基础集 + 动态集，同名以动态集为准）。
   * @returns Skill 列表（基础集顺序在前，动态新增的追加在后）
   */
  listAll(): Skill[] {
    const merged = new Map(this.skills);
    for (const [name, skill] of this.dynamic) merged.set(name, skill);
    return Array.from(merged.values());
  }

  /**
   * 简单关键词搜索 — 匹配 name、description 和 instructions 字段。
   * @param query - 搜索关键词
   * @param limit - 最大返回结果数，默认 10
   * @returns 按相关度评分排序的搜索结果列表
   */
  search(query: string, limit = 10): Array<{ name: string; description: string; score: number }> {
    const q = query.toLowerCase();
    const results: Array<{ name: string; description: string; score: number }> = [];
    for (const skill of this.listAll()) {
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