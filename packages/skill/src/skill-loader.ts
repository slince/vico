// @vico/skill - SkillLoader 定义（可标注是否为动态来源）

import type {Skill} from './types.js';

/**
 * Skill 加载器 — 返回 Skill 数组的函数。
 *
 * `dynamic` 决定 {@link SkillRegistry} 的缓存策略：
 * - `true`：每次访问 registry 时重新执行（运行期会变化的来源，如 Agent 个人技能目录）；
 * - `false` / 省略：首次执行后缓存，后续复用结果。
 */
export interface SkillLoader {
  (): Promise<Skill[]>;
  /** 是否为动态来源（默认 false） */
  dynamic?: boolean;
}

/**
 * 定义一个带 `dynamic` 标注的 SkillLoader。
 *
 * @param load - 实际加载函数
 * @param options - `dynamic` 为 true 时每次访问都重新执行
 * @returns 标注了 `dynamic` 的加载器
 */
export function defineSkillLoader(
  load: () => Promise<Skill[]>,
  options: { dynamic?: boolean } = {},
): SkillLoader {
  return Object.assign(load, { dynamic: options.dynamic ?? false });
}