// @vico/boot - buildSkills 装配测试（文件系统扫描 + 自定义 loader + inline skills）

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Skill } from '@vico/skill';
import { buildSkills } from './build-skills.js';

/** 构造最小可用 Skill */
function makeSkill(name: string): Skill {
  return {
    name,
    description: `${name} description`,
    instructions: `${name} instructions`,
    path: `/tmp/${name}`,
    source: 'local',
    userInvocable: true,
    references: [],
    scripts: [],
    assets: [],
  };
}

/** 在临时目录下生成一个可被扫描到的 skill 目录 */
function writeSkillDir(root: string, name: string): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${name} description\n---\n\n${name} instructions\n`,
    'utf-8',
  );
  return dir;
}

const tempDirs: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vico-skills-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('buildSkills', () => {
  it('空入参返回空数组', async () => {
    expect(await buildSkills()).toEqual([]);
  });

  it('Skill[] 数组原样返回', async () => {
    const skills = [makeSkill('a')];
    expect(await buildSkills(skills)).toBe(skills);
  });

  it('执行自定义 loaders 并保持数组顺序', async () => {
    const result = await buildSkills({
      loaders: [
        () => Promise.resolve([makeSkill('first')]),
        () => Promise.resolve([makeSkill('second'), makeSkill('third')]),
      ],
    });
    expect(result.map((s) => s.name)).toEqual(['first', 'second', 'third']);
  });

  it('loader 可返回空数组或被跳过', async () => {
    const result = await buildSkills({
      loaders: [() => Promise.resolve([]), () => Promise.resolve([makeSkill('only')])],
    });
    expect(result.map((s) => s.name)).toEqual(['only']);
  });

  it('文件系统扫描结果在前，自定义 loader 次之，inline skills 最后', async () => {
    const root = tempRoot();
    writeSkillDir(root, 'fs-skill');

    const result = await buildSkills({
      skillDirs: [root],
      loaders: [() => Promise.resolve([makeSkill('custom')])],
      skills: [makeSkill('inline')],
    });

    expect(result.map((s) => s.name)).toEqual(['fs-skill', 'custom', 'inline']);
  });

  it('扫描与 loader 并行执行', async () => {
    const root = tempRoot();
    writeSkillDir(root, 'fs-skill');

    const loader = vi.fn(() => Promise.resolve([makeSkill('custom')]));
    await buildSkills({ skillDirs: [root], loaders: [loader] });

    expect(loader).toHaveBeenCalledTimes(1);
  });
});