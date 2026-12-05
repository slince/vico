// @vico/boot - Skill 装配工具（扫描文件系统 + inline skills 合并）

import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { createFSSkillLoader, type Skill, type SkillLoader } from '@vico/skill';

export type { Skill, SkillLoader } from '@vico/skill';

/** 各产品全局 Skills 默认目录 */
const COMPATIBLE_SKILL_ROOTS = [
  '.claude/skills',
  '.openclaw/skills',
  '.hermes/skills',
  '.agents/skills',
];

/** Skill 扫描配置 */
export type SkillSettings = {
  /** Vico 原生 Skill 扫描根目录 */
  skillDirs?: string[];

  /**
   * 自定义 Skill 加载器（如远程仓库、数据库、应用层动态注册的 Skill）。
   *
   * 按数组顺序执行，结果追加在文件系统扫描结果之后、`skills` 之前；
   * 与文件系统扫描并行执行，可与 `skillDirs` / `compatible` 组合使用。
   */
  loaders?: SkillLoader[];

  skills?: Skill[];

  /** 开启后自动扫描第三方 AI Agent 产品的全局 Skills（Claude、OpenClaw、Hermes、通用 agents） */
  compatible?: boolean;
};

export type SkillOptions = Skill[] | SkillSettings;

/**
 * 汇总 SkillSettings 中所有待扫描目录。
 *
 * @param settings - Skill 扫描配置
 * @returns 所有待扫描的绝对路径列表
 */
function collectSkillDirs(settings: SkillSettings): string[] {
  const dirs: string[] = [];
  if (settings.skillDirs) {
    dirs.push(...settings.skillDirs);
  }
  if (settings.compatible) {
    const home = homedir();
    for (const rel of COMPATIBLE_SKILL_ROOTS) {
      dirs.push(resolve(home, rel));
    }
  }
  return dirs;
}

/**
 * 装配 Skill 列表：文件系统扫描 + 自定义 loader + inline skills 合并。
 *
 * - `undefined` / 空 → `[]`
 * - `Skill[]` 数组形式 → 原样返回
 * - `SkillSettings` 对象形式 → 按 `skillDirs` 扫描，`compatible` 时追加全局第三方 Skills 目录，
 *   并行执行 `loaders` 中的自定义加载器，最后合并 `skills`（同名技能后者覆盖前者）
 *
 * @param skillsOptions - Skill 装配选项
 * @returns 解析后的 Skill 列表
 */
export async function buildSkills(skillsOptions?: SkillOptions): Promise<Skill[]> {
  if (!skillsOptions) {
    return [];
  }

  // Skill[] 数组形式
  if (Array.isArray(skillsOptions)) {
    return skillsOptions;
  }

  // SkillSettings 对象形式
  const { skills: inlineSkills, loaders = [] } = skillsOptions;

  // 文件系统扫描与自定义加载器并行执行，结果按「扫描 → 自定义 loader 顺序」拼接
  const tasks: Array<Promise<Skill[]>> = [];
  const dirs = collectSkillDirs(skillsOptions);
  if (dirs.length) {
    tasks.push(createFSSkillLoader(dirs)());
  }
  for (const loader of loaders) {
    tasks.push(loader());
  }

  const all = (await Promise.all(tasks)).flat();
  if (inlineSkills) {
    all.push(...inlineSkills);
  }
  return all;
}
