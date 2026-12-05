// @vico/server - Agent 个人技能加载测试（目录扫描、缓存失效、异常降级）

import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentSkillsDir, clearAgentSkillsCache, loadAgentSkills } from '../agent-skill-loader.js';

/** 写入一个最小可解析的 SKILL.md */
async function writeSkill(skillsDir: string, name: string, description: string): Promise<string> {
  const dir = join(skillsDir, name);
  await mkdir(dir, { recursive: true });
  const md = join(dir, 'SKILL.md');
  await writeFile(md, `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nBody.\n`, 'utf-8');
  return md;
}

describe('loadAgentSkills', () => {
  let homeRoot: string;
  let skillsDir: string;

  beforeEach(async () => {
    homeRoot = await mkdtemp(join(tmpdir(), 'vico-agent-home-'));
    skillsDir = join(homeRoot, 'agent-1', 'skills');
    clearAgentSkillsCache();
  });

  afterEach(async () => {
    clearAgentSkillsCache();
    await rm(homeRoot, { recursive: true, force: true });
  });

  it('读取个人主页下的技能目录', async () => {
    await writeSkill(skillsDir, 'alpha', 'Alpha skill');
    await writeSkill(skillsDir, 'beta', 'Beta skill');

    const skills = await loadAgentSkills('agent-1', { homeRoot });

    expect(skills.map((s) => s.name).sort()).toEqual(['alpha', 'beta']);
    expect(skills[0].path.startsWith(skillsDir)).toBe(true);
  });

  it('SKILL.md 未变化时命中缓存，变化后重新解析', async () => {
    const md = await writeSkill(skillsDir, 'alpha', 'Alpha skill');

    const first = await loadAgentSkills('agent-1', { homeRoot });
    const second = await loadAgentSkills('agent-1', { homeRoot });
    expect(second).toBe(first);

    await writeFile(md, '---\nname: alpha\ndescription: Updated skill\n---\n\n# alpha\n', 'utf-8');
    // 显式推进 mtime，避免同毫秒写入导致签名不变
    const later = new Date(Date.now() + 5_000);
    await utimes(md, later, later);

    const third = await loadAgentSkills('agent-1', { homeRoot });
    expect(third[0].description).toBe('Updated skill');
  });

  it('目录不存在时返回空数组', async () => {
    await expect(loadAgentSkills('missing-agent', { homeRoot })).resolves.toEqual([]);
  });

  it('非法 agent id 直接返回空数组', async () => {
    await expect(loadAgentSkills('../escape', { homeRoot })).resolves.toEqual([]);
  });

  it('agentSkillsDir 拼接主页根目录', () => {
    expect(agentSkillsDir('agent-1')).toBe('~/vico/agents/agent-1/skills');
    expect(agentSkillsDir('agent-1', '/tmp/home/')).toBe('/tmp/home/agent-1/skills');
  });
});