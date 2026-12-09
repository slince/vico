// @vico/tool - ToolLoader 定义（可标注是否为动态来源）

import type {Tool} from './types.js';

/**
 * 工具加载器 — 返回 Tool 数组的函数，与 `@vico/skill` 的 `SkillLoader` 同构。
 *
 * `dynamic` 决定 {@link ToolRegistry} 的刷新策略：
 * - `true`：每个 turn 起始重新执行（运行期会变化的来源，如按 Agent 动态下发的工具）；
 * - `false` / 省略：首次解析后缓存，后续 turn 复用结果。
 *
 * 注意与 SkillLoader 的差异：Skill 的 registry 在每次读取时都可能重解析，
 * 而工具集在一个 turn 内必须是稳定快照（模型看到的工具、审批判定、执行查找要一致），
 * 因此动态 loader 的刷新粒度是 **turn**，由引擎在 turn 起始显式调用 `resolve()`。
 */
export interface ToolLoader {
  (): Promise<Tool[]>;
  /** 是否为动态来源（默认 false） */
  dynamic?: boolean;
}

/**
 * 定义一个带 `dynamic` 标注的 ToolLoader。
 *
 * @param load - 实际加载函数
 * @param options - `dynamic` 为 true 时每个 turn 重新执行
 * @returns 标注了 `dynamic` 的加载器
 */
export function defineToolLoader(
  load: () => Promise<Tool[]>,
  options: {dynamic?: boolean} = {},
): ToolLoader {
  return Object.assign(load, {dynamic: options.dynamic ?? false});
}

/**
 * 并发执行多个加载器并拍平结果，单个 loader 失败不影响其余来源（失败视作空集）。
 *
 * @param loaders - 加载器（单个或数组）
 * @returns 全部加载器产出的 Tool 列表（按声明顺序拼接）
 */
export async function loadTools(loaders: ToolLoader | ToolLoader[] = []): Promise<Tool[]> {
  const list = Array.isArray(loaders) ? loaders : [loaders];
  if (list.length === 0) return [];

  const results = await Promise.all(
    list.map(async (loader) => {
      try {
        return await loader();
      } catch {
        return [];
      }
    }),
  );
  return results.flat();
}
