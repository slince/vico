// @vico/boot - Skill 领域 provider（扫描并注册 skills）

import type { SkillLoader } from '@vico/skill';
import { buildSkills } from '../lib/build-skills.js';
import { skillsSchema } from '../config/schemas/index.js';
import { SKILL_LOADER_TAG, type VicoServiceProvider } from '../tokens.js';

/**
 * Skill provider：声明 `skills` 配置段 schema，并注册 `skills` 服务。
 *
 * 装配来源三路合并（顺序即最终优先级，同名后者覆盖前者）：
 * 1. `skills.scan_paths` 文件系统扫描；`compatible` 开启时追加全局第三方 Skills 目录；
 * 2. 容器内打了 `SKILL_LOADER_TAG`（`skill.loader`）标签的服务，按注册顺序
 *    `resolveByTag` 收集为自定义 `SkillLoader` 数组；
 * 3. （应用层可通过 `buildSkills` 自行追加 inline skills，本 provider 不涉及）。
 *
 * 工厂为异步（文件系统扫描 + 异步 loader），需通过 `resolve('skills')` 解析。
 * 标签服务在解析时才收集，因此使用方可在 `setup` 阶段（provider 注册之后）补注册 loader。
 */
export const skillsProvider: VicoServiceProvider = {
  register(c) {
    c.registerConfig('skills', skillsSchema);

    c.register('skills', async ({ getConfig }) => {
      const { scan_paths, compatible } = getConfig('skills');
      const loaders = await c.resolveByTag<SkillLoader>(SKILL_LOADER_TAG);
      return buildSkills({ skillDirs: scan_paths, compatible, loaders });
    });
  },
};