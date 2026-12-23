import { describe, expect, it, vi } from 'vitest';
import { ToolExecutor } from './tool-executor.js';
import type { Tool } from './types.js';
import type { ToolLoader } from './tool-loader.js';
import { ToolRegistry } from './tool-registry.js';

/** 构造一个最小可用的 Tool 桩 */
function makeTool(name: string, kind: Tool['kind'] = 'readonly'): Tool {
  return {
    name,
    description: name,
    inputSchema: {} as Tool['inputSchema'],
    policy: 'auto',
    kind,
    tags: [],
    execute: async () => name,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('ToolRegistry 加载器', () => {
  it('静态 loader 只执行一次，后续 resolve 复用快照', async () => {
    const loader = vi.fn(async () => [makeTool('remote')]) as unknown as ToolLoader;
    const registry = new ToolRegistry([], [loader]);

    await registry.resolve();
    await registry.resolve();

    expect(loader).toHaveBeenCalledTimes(1);
    expect(registry.list().map((t) => t.name)).toEqual(['remote']);
  });

  it('dynamic loader 每次 resolve 都重新执行，并整体替换自身快照', async () => {
    let names = ['a', 'b'];
    const loader = Object.assign(async () => names.map((n) => makeTool(n)), { dynamic: true }) as ToolLoader;
    const registry = new ToolRegistry([], [loader]);

    await registry.resolve();
    expect(registry.list().map((t) => t.name)).toEqual(['a', 'b']);

    // 来源侧删除一个工具：刷新后应从视图中真正消失
    names = ['b', 'c'];
    await registry.resolve();
    expect(registry.list().map((t) => t.name)).toEqual(['b', 'c']);
    expect(registry.has('a')).toBe(false);
  });

  it('合并顺序：基础集在前，loader 按声明顺序覆盖同名工具，后者优先', async () => {
    const base = makeTool('shared');
    const first = Object.assign(async () => [makeTool('shared')], { dynamic: true }) as ToolLoader;
    const second = Object.assign(
      async () => [{ ...makeTool('shared'), description: 'from-second' }],
      { dynamic: true },
    ) as ToolLoader;

    const registry = new ToolRegistry([base, makeTool('only-base')], [first, second]);
    await registry.resolve();

    expect(registry.get('shared')?.description).toBe('from-second');
    // 同名覆盖保留基础集的插入位置（与 SkillRegistry 一致）
    expect(registry.list().map((t) => t.name)).toEqual(['shared', 'only-base']);
  });

  it('loader 失败不抛错：首次失败视作空集，之后失败沿用上一份快照', async () => {
    let fail = true;
    let names = ['x'];
    const loader = Object.assign(
      async () => {
        if (fail) throw new Error('boom');
        return names.map((n) => makeTool(n));
      },
      { dynamic: true },
    ) as ToolLoader;

    const registry = new ToolRegistry([makeTool('base')], loader);
    await expect(registry.resolve()).resolves.toBe(1);

    fail = false;
    await registry.resolve();
    expect(registry.list().map((t) => t.name)).toEqual(['base', 'x']);

    fail = true;
    names = [];
    await registry.resolve();
    expect(registry.list().map((t) => t.name)).toEqual(['base', 'x']);
  });

  it('并发 resolve 共用同一加载任务', async () => {
    const loader = vi.fn(async () => {
      await sleep(10);
      return [makeTool('slow')];
    }) as unknown as ToolLoader;
    const registry = new ToolRegistry([], [loader]);

    await Promise.all([registry.resolve(), registry.resolve(), registry.resolve()]);

    expect(loader).toHaveBeenCalledTimes(1);
    expect(registry.size).toBe(1);
  });

  it('add / delete 只影响当前视图，下次 resolve 按 loader 快照重建', async () => {
    const loader = Object.assign(async () => [makeTool('from-loader')], { dynamic: true }) as ToolLoader;
    const registry = new ToolRegistry([makeTool('base')], [loader]);
    await registry.resolve();

    registry.add(makeTool('manual'));
    registry.delete('from-loader');
    expect(registry.list().map((t) => t.name)).toEqual(['base', 'manual']);

    await registry.resolve();
    expect(registry.list().map((t) => t.name)).toEqual(['base', 'from-loader']);
  });
});

describe('ToolRegistry × ToolExecutor', () => {
  it('loader 提供的工具能被执行器按 turn 快照找到并执行', async () => {
    const dynamicTool = {
      ...makeTool('dyn-tool', 'readonly'),
      execute: async () => 'dyn-ok',
    };
    const loader = Object.assign(async () => [dynamicTool], { dynamic: true }) as ToolLoader;
    const registry = new ToolRegistry([], [loader]);
    await registry.resolve();

    const executor = new ToolExecutor({ tools: [] });
    const results = await executor.executeToolCalls(
      [{ id: 'c1', name: 'dyn-tool', args: {} }],
      { decisions: new Map(), signal: new AbortController().signal } as never,
      undefined,
      registry.list(),
    );

    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('success');
    expect(results[0].output).toBe('dyn-ok');
    expect(executor.findTool('dyn-tool')).toBeUndefined();
    expect(executor.findTool('dyn-tool', registry.list())?.name).toBe('dyn-tool');
  });
});

describe('ToolRegistry fork（按 turn 派生视图）', () => {
  it('子视图的增删不影响父注册表，也互不影响', () => {
    const registry = new ToolRegistry([makeTool('base')]);

    const first = registry.fork();
    first.add(makeTool('turn-only'));
    first.delete('base');

    expect(first.list().map((t) => t.name)).toEqual(['turn-only']);
    expect(registry.list().map((t) => t.name)).toEqual(['base']);
    expect(registry.fork().list().map((t) => t.name)).toEqual(['base']);
  });

  it('共享 loader 状态：静态 loader 全局只跑一次，动态刷新对已派生视图可见', async () => {
    const staticLoader = vi.fn(async () => [makeTool('static')]) as unknown as ToolLoader;
    let names = ['dyn-1'];
    const dynamicLoader = Object.assign(async () => names.map((n) => makeTool(n)), {
      dynamic: true,
    }) as ToolLoader;

    const registry = new ToolRegistry([makeTool('base')], [staticLoader, dynamicLoader]);

    const turnOne = registry.fork();
    await turnOne.resolve();
    expect(turnOne.list().map((t) => t.name)).toEqual(['base', 'static', 'dyn-1']);

    // turn 内新增的工具不回流；下一轮 fork 从父视图重新出发
    turnOne.add(makeTool('turn-only'));
    names = ['dyn-2'];
    const turnTwo = registry.fork();
    await turnTwo.resolve();

    expect(turnTwo.list().map((t) => t.name)).toEqual(['base', 'static', 'dyn-2']);
    expect(turnTwo.has('turn-only')).toBe(false);
    expect(staticLoader).toHaveBeenCalledTimes(1);
  });

  it('父注册表后续 registerAll 的工具对已派生视图可见', async () => {
    const registry = new ToolRegistry([makeTool('base')]);
    const turn = registry.fork();
    await turn.resolve();

    registry.registerAll([makeTool('late')]);
    const next = registry.fork();
    await next.resolve();

    expect(next.has('late')).toBe(true);
    expect(turn.has('late')).toBe(false);
  });
});

describe('ToolRegistry clone（Agent 级独立副本）', () => {
  it('追加的工具只作用于副本，不回写父注册表，且共享 loader 状态', async () => {
    let names = ['remote_1'];
    const loader = Object.assign(async () => names.map((n) => makeTool(n)), { dynamic: true }) as ToolLoader;
    const base = new ToolRegistry([makeTool('container')], [loader]);
    await base.resolve();

    const agent = base.clone();
    agent.registerAll([makeTool('skill_list')]);

    expect(agent.list().map((t) => t.name)).toEqual(['container', 'remote_1', 'skill_list']);
    expect(base.has('skill_list')).toBe(false);

    names = ['remote_2'];
    await agent.resolve();
    expect(agent.has('remote_2')).toBe(true);
    expect(agent.has('remote_1')).toBe(false); // 动态 loader 整体替换快照
  });

  it('clone 可追加专属 loader，父注册表看不到也不执行它', async () => {
    const base = new ToolRegistry([makeTool('container')]);
    const extra = vi.fn(async () => [makeTool('mcp__echo__sum')]) as unknown as ToolLoader;

    const agent = base.clone([extra]);
    await agent.resolve();

    expect(agent.has('mcp__echo__sum')).toBe(true);
    expect(extra).toHaveBeenCalledTimes(1);

    // 父注册表既没有该 loader 的条目，也不会执行它
    await base.resolve();
    expect(base.has('mcp__echo__sum')).toBe(false);
    expect(extra).toHaveBeenCalledTimes(1);
  });
});
