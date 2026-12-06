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
 * @param skills - 静态 Skill 列表（Agent 绑定技能）
 * @param loaders - 额外加载器；`dynamic: true` 的加载器会在每次工具调用时重新执行，
 *   使运行期新增/删除的技能（如 Agent 个人技能目录）立即可见，工具侧无需手动刷新
 * @param fs - skill_read 使用的文件系统实现，默认本地；动态来源指向远程路径时传对应适配器
 * @returns 包含两个 Skill 工具的数组
 */
export function createSkillTools(
  skills: Skill[],
  loaders: SkillLoader | SkillLoader[] = [],
  fs: Filesystem = localFilesystem,
): Tool[] {
  const registry = new SkillRegistry(skills, loaders);

  return [
    createSkillListTool(registry),
    createSkillReadTool(registry, fs),
  ];
}
