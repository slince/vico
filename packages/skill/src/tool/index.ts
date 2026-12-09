// @vico/skill - Skill 工具入口（list / read）

import { SkillRegistry } from '../skill-registry.js';
import { createSkillListTool } from './skill-list.js';
import { createSkillReadTool } from './skill-read.js';
import type { Skill } from '../types.js';
import type { SkillLoader } from '../skill-loader.js';
import { localFilesystem, type Filesystem } from '@vico/fs';
import type { Tool } from '@vico/tool';

export { createSkillListTool } from './skill-list.js';
export { createSkillReadTool } from './skill-read.js';

/**
 * 创建 Skill 模块的全部工具（list / read）。
 *
 * 传入注册表时直接复用（与 Agent.skills 同一份技能视图，动态来源共享缓存）；
 * 传入数组时内部新建注册表。
 *
 * @param skills - 技能来源：注册表，或静态 Skill 列表（Agent 绑定技能）
 * @param loaders - 额外加载器，仅在 `skills` 传数组时生效；`dynamic: true` 的加载器会在每次工具调用时重新执行，
 *   使运行期新增/删除的技能（如 Agent 个人技能目录）立即可见，工具侧无需手动刷新
 * @param fs - skill_read 使用的文件系统实现，默认本地；动态来源指向远程路径时传对应适配器
 * @returns 包含两个 Skill 工具的数组
 */
export function createSkillTools(
  skills: Skill[] | SkillRegistry,
  loaders: SkillLoader | SkillLoader[] = [],
  fs: Filesystem = localFilesystem,
): Tool[] {
  const registry =
    skills instanceof SkillRegistry ? skills : new SkillRegistry(skills, loaders);

  return [
    createSkillListTool(registry),
    createSkillReadTool(registry, fs),
  ];
}
