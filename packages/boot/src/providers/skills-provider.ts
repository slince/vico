// @vico/boot - Skill 领域 provider（扫描并注册 skills）

import { SkillRegistry, type SkillLoader } from '@vico/skill';
import { buildSkills } from '../lib/build-skills.js';
import { skillsSchema } from '../config/schemas/index.js';
import { SKILL_LOADER_TAG, type VicoServiceProvider } from '../tokens.js';

/**
 * Skill provider：声明 `skills` 配置段 schema，并注册 `skills` 服务（{@link SkillRegistry}）。
 *
 * 装配来源两路，交给注册表合并（同名后者覆盖前者）：
 * 1. **基础集**：`skills.scan_paths` 文件系统扫描；`compatible` 开启时追加全局第三方 Skills 目录
 *    —— 由 `buildSkills` 一次性扫描后作为静态技能写入基础集；
 * 2. **加载器集**：容器内打了 `SKILL_LOADER_TAG`（`skill.loader`）标签的服务，`resolveByTag` 收集为
 *    `SkillLoader` 数组原样交给注册表 —— `dynamic: true` 每次读取刷新，否则首次缓存。
 *
 * 加载器不在装配时提前执行，因此动态来源不会冻结在容器初始化那一刻。
 * 应用层如需追加 inline skills，用 {@link SkillRegistry.registerAll} 或自行构造注册表后传入 Agent。
 *
 * 工厂为异步（文件系统扫描），需通过 `resolve('skills')` 解析。
 * 标签服务在解析时才收集，因此使用方可在 `setup` 阶段（provider 注册之后）补注册 loader。
 */
export const skillsProvider: VicoServiceProvider = {
  register(c) {
    c.registerConfig('skills', skillsSchema);

    c.register('skills', async ({ getConfig }) => {
      const { scan_paths, compatible } = getConfig('skills');
      const loaders = await c.resolveByTag<SkillLoader>(SKILL_LOADER_TAG);
      const scanned = await buildSkills({ skillDirs: scan_paths, compatible });

      return new SkillRegistry(scanned, loaders);
    });
  },
};
