// @vico/skill - SkillRegistry 加载策略（静态缓存 / 动态重载）与 skill 工具测试

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SkillRegistry } from './skill-registry.js';
import { defineSkillLoader } from './skill-loader.js';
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

describe('SkillRegistry 加载策略', () => {
  it('静态 loader 只执行一次，后续复用缓存', async () => {
    const load = vi.fn(async () => [makeSkill('static-a', '/tmp/static-a')]);
    const registry = new SkillRegistry([], [defineSkillLoader(load)]);

    await registry.listAll();
    await registry.listAll();
    await registry.get('static-a');

    expect(load).toHaveBeenCalledTimes(1);
  });

  it('动态 loader 每次访问都重新执行', async () => {
    const load = vi.fn(async () => [makeSkill('dynamic-a', '/tmp/dynamic-a')]);
    const registry = new SkillRegistry([], [defineSkillLoader(load, { dynamic: true })]);

    await registry.listAll();
    await registry.listAll();
    await registry.get('dynamic-a');

    expect(load).toHaveBeenCalledTimes(3);
  });

  it('动态 loader 返回空后其技能消失，基础集不受影响', async () => {
    let loaded = [makeSkill('temp', '/tmp/temp')];
    const registry = new SkillRegistry(
      [makeSkill('bound', '/tmp/bound')],
      [defineSkillLoader(async () => loaded, { dynamic: true })],
    );

    await registry.listAll();
    expect((await registry.get('temp'))?.path).toBe('/tmp/temp');

    loaded = [];
    expect(await registry.get('temp')).toBeUndefined();
    expect((await registry.get('bound'))?.path).toBe('/tmp/bound');
  });

  it('同名优先级：后声明的 loader > 先声明 > 基础集', async () => {
    const registry = new SkillRegistry(
      [makeSkill('dup', '/tmp/base', 'base')],
      [
        defineSkillLoader(async () => [makeSkill('dup', '/tmp/first', 'first')]),
        defineSkillLoader(async () => [makeSkill('dup', '/tmp/second', 'second')]),
      ],
    );

    expect((await registry.get('dup'))?.description).toBe('second');
    expect((await registry.listAll()).find((s) => s.name === 'dup')?.description).toBe('second');
  });

  it('loader 抛错时保留上一次快照', async () => {
    let shouldThrow = false;
    const registry = new SkillRegistry(
      [],
      [
        defineSkillLoader(
          async () => {
            if (shouldThrow) throw new Error('disk error');
            return [makeSkill('alpha', '/tmp/alpha')];
          },
          { dynamic: true },
        ),
      ],
    );

    await registry.get('alpha');
    shouldThrow = true;
    expect((await registry.get('alpha'))?.path).toBe('/tmp/alpha');
  });

  it('并发访问同一 tick 内只触发一次加载', async () => {
    let resolveLoad: (skills: Skill[]) => void = () => {};
    const load = vi.fn(
      () =>
        new Promise<Skill[]>((resolve) => {
          resolveLoad = resolve;
        }),
    );
    const registry = new SkillRegistry([], [defineSkillLoader(load, { dynamic: true })]);

    const both = Promise.all([registry.listAll(), registry.listAll()]);
    resolveLoad([makeSkill('once', '/tmp/once')]);
    await both;

    expect(load).toHaveBeenCalledTimes(1);
  });

  it('search 基于合并结果', async () => {
    const registry = new SkillRegistry(
      [makeSkill('pdf-tools', '/tmp/pdf')],
      [defineSkillLoader(async () => [makeSkill('excel-tools', '/tmp/excel')], { dynamic: true })],
    );

    const results = await registry.search('excel');
    expect(results[0]?.name).toBe('excel-tools');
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

  it('工具侧无需手动刷新即可列出并读取动态技能', async () => {
    const tools = createSkillTools(
      [makeSkill('bound', '/tmp/bound')],
      [defineSkillLoader(async () => [makeSkill('dynamic-b', join(dir, 'dynamic-b'))], { dynamic: true })],
    );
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

describe('SkillRegistry clone（Agent 级派生）', () => {
  it('追加的 loader 只作用于副本，基础集与已有 loader 状态共享', async () => {
    const baseLoader = vi.fn(async () => [makeSkill('container-dynamic', '/tmp/c')]);
    const base = new SkillRegistry([makeSkill('shared', '/tmp/s')], [
      defineSkillLoader(baseLoader, { dynamic: true }),
    ]);

    const extra = defineSkillLoader(async () => [makeSkill('personal', '/tmp/p')], { dynamic: true });
    const agent = base.clone([extra]);

    expect((await agent.listAll()).map((s) => s.name).sort()).toEqual([
      'container-dynamic',
      'personal',
      'shared',
    ]);
    expect((await base.listAll()).map((s) => s.name).sort()).toEqual([
      'container-dynamic',
      'shared',
    ]);
    expect(baseLoader).toHaveBeenCalledTimes(2); // 父、子各一次，快照各自持有
  });
});
