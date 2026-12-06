// @vico/skill - SkillRegistry 动态来源与 skill 工具刷新测试

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SkillRegistry } from './skill-registry.js';
import { createSkillTools } from './tool/index.js';
import type { Skill } from './types.js';

/** 构造 Skill */
function makeSkill(name: string, path: string, description = `${name} desc`): Skill {
  return {
    name,
    description,
    instructions: `${name} instructions`,
    path,
    source: 'local',
    userInvocable: true,
    references: [],
    scripts: [],
    assets: [],
  };
}

/** 直接调用工具（createTool 会先按 inputSchema 解析 call.args） */
function callTool(tool: { execute: (call: never, ctx: never) => Promise<unknown> }, args: unknown) {
  return tool.execute({ id: 'call-1', name: '', args } as never, {} as never);
}

describe('SkillRegistry 动态来源', () => {
  it('refresh 后包含动态技能，同名以动态为准', async () => {
    let dynamic = [makeSkill('base', '/tmp/base-dyn', 'dynamic version'), makeSkill('extra', '/tmp/extra')];
    const registry = new SkillRegistry([makeSkill('base', '/tmp/base')], async () => dynamic);

    await registry.refresh();

    expect(registry.get('base')?.description).toBe('dynamic version');
    expect(registry.get('extra')?.path).toBe('/tmp/extra');
    expect(registry.listAll().map((s) => s.name)).toEqual(['base', 'extra']);
  });

  it('动态技能被删除后从 registry 消失', async () => {
    let dynamic = [makeSkill('temp', '/tmp/temp')];
    const registry = new SkillRegistry([], async () => dynamic);
    await registry.refresh();
    expect(registry.get('temp')).toBeDefined();

    dynamic = [];
    await registry.refresh();
    expect(registry.get('temp')).toBeUndefined();
  });

  it('动态来源抛错时保留上一次快照', async () => {
    let shouldThrow = false;
    const registry = new SkillRegistry([], async () => {
      if (shouldThrow) throw new Error('disk error');
      return [makeSkill('alpha', '/tmp/alpha')];
    });

    await registry.refresh();
    shouldThrow = true;
    await registry.refresh();

    expect(registry.get('alpha')?.path).toBe('/tmp/alpha');
  });
});

describe('skill 工具的动态技能读取', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'vico-skill-dyn-'));
    await mkdir(join(dir, 'dynamic-b'), { recursive: true });
    await writeFile(join(dir, 'dynamic-b', 'SKILL.md'), '# dynamic-b\n\nbody\n', 'utf-8');
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('skill_list 与 skill_read 都能看到动态来源的技能', async () => {
    const tools = createSkillTools([makeSkill('bound', '/tmp/bound')], async () => [
      makeSkill('dynamic-b', join(dir, 'dynamic-b')),
    ]);
    const list = tools.find((t) => t.name === 'skill_list')!;
    const read = tools.find((t) => t.name === 'skill_read')!;

    const listed = (await callTool(list, {})) as { skills: Array<{ name: string }> };
    expect(listed.skills.map((s) => s.name).sort()).toEqual(['bound', 'dynamic-b']);

    const content = (await callTool(read, { skillName: 'dynamic-b', filePath: 'SKILL.md' })) as {
      content: string;
    };
    expect(content.content).toContain('# dynamic-b');
  });
});