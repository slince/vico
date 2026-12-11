// @vico/boot - 启动层测试（默认配置加载、用户覆盖、两阶段时序、真实装配）

import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AgentRuntime } from '@vico/agent';
import { CheckpointPurge, MemoryCheckpointStore } from '@vico/checkpoint';
import { MysqlCheckpointStore } from '@vico/checkpoint-mysql';
import { MemoryStore } from '@vico/memory';
import { InMemoryVectorStore } from '@vico/rag';
import { ChromaVectorStore } from '@vico/rag-chroma';
import { LibSQLVectorStore } from '@vico/rag-libsql';
import { InMemoryThreadStore } from '@vico/thread';
import { LibSqlThreadStore } from '@vico/thread-libsql';
import { localFilesystem } from '@vico/fs';
import { defineSkillLoader, type Skill, type SkillLoader } from '@vico/skill';
import type { Tool } from '@vico/tool';
import { z } from 'zod';
import { createVicoContainer, vicoProviders } from './bootstrap.js';
import { defineToolLoader } from '@vico/tool';
import { AGENT_TOOL_TAG, SKILL_LOADER_TAG, TOOL_LOADER_TAG, type VicoServiceProvider, type VicoTokens } from './tokens.js';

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

/** 构造最小可用 Tool */
function makeTool(name: string): Tool {
  return {
    name,
    description: `${name} tool`,
    inputSchema: z.object({}),
    policy: 'auto',
    kind: 'readonly',
    tags: [],
    execute: async () => ({ ok: true }),
  };
}

/** 写一个临时配置文件并返回其路径 */
function writeTempConfig(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'vico-boot-'));
  const file = join(dir, 'config.yaml');
  writeFileSync(file, content, 'utf-8');
  return file;
}

describe('createVicoContainer', () => {
  it('加载内置默认配置', async () => {
    const c = await createVicoContainer();
    expect(c.getConfig('agent').max_cached).toBe(50);
    expect(c.getConfig('logger').level).toBe('info');
    expect(c.getConfig('skills').scan_paths).toEqual([]);
    expect(c.getConfig('skills').compatible).toBe(false);
    expect(c.getConfig('rag').embedder).toBe('openai/text-embedding-3-small');
    expect(c.getConfig('memory').ltm_max_entries).toBe(10000);
    expect(c.getConfig('tool').timeout_ms).toBe(30000);
    expect(c.getConfig('bash').backend).toBe('local');
    expect(c.getConfig('checkpoint').ttl_days).toBe(30);
    expect(c.getConfig('storage').thread).toBe('memory');
    expect(c.getConfig('storage').checkpoint).toBe('memory');
    expect(c.getConfig('storage').vector).toBe('memory');
    expect(c.getConfig('storage').db_service).toBe('db');
    expect(c.getConfig('storage').client_service).toBe('client');
  });

  it('用户配置整段覆盖默认配置', async () => {
    const file = writeTempConfig(
      'rag:\n  chunk_size: 256\n  chunk_overlap: 32\n  retrieval_top_k: 3\n  embedder: local\n',
    );
    const c = await createVicoContainer({ configPath: file });
    expect(c.getConfig('rag').chunk_size).toBe(256);
    expect(c.getConfig('rag').embedder).toBe('local');
    // 未被覆盖的段仍来自默认配置
    expect(c.getConfig('memory').ltm_max_entries).toBe(10000);
    rmSync(join(file, '..'), { recursive: true, force: true });
  });

  it('段内缺失字段由 schema 默认值兜底', async () => {
    const file = writeTempConfig('fs:\n  base_path: /tmp/ws\n');
    const c = await createVicoContainer({ configPath: file });
    expect(c.getConfig('fs').base_path).toBe('/tmp/ws');
    expect(c.getConfig('fs').filesystem_backend).toBe('local');
    expect(c.get('workspace')).toBe('/tmp/ws');
    rmSync(join(file, '..'), { recursive: true, force: true });
  });
});

describe('bootstrap 两阶段时序', () => {
  it('所有 provider 先 register 再 boot', async () => {
    const events: string[] = [];
    const mk = (name: string): VicoServiceProvider => ({
      register() {
        events.push(`${name}:register`);
      },
      boot() {
        events.push(`${name}:boot`);
      },
    });
    const c = await createVicoContainer({
      setup: async (container) => {
        for (const provider of [mk('a'), mk('b'), mk('c')]) {
          await container.registerProvider(provider);
        }
      },
    });
    await c.boot();
    expect(events).toEqual(['a:register', 'b:register', 'c:register', 'a:boot', 'b:boot', 'c:boot']);
  });
});

describe('providers 真实装配', () => {
  it('createVicoContainer + boot 后可 get 出 framework 核心依赖', async () => {
    const c = await createVicoContainer();
    await c.boot();
    expect(c.get('thread')).toBeInstanceOf(InMemoryThreadStore);
    expect(c.get('checkpointStore')).toBeInstanceOf(MemoryCheckpointStore);
    expect(c.get('checkpointPurge')).toBeInstanceOf(CheckpointPurge);
    expect(c.get('logger')).toBeTruthy();
    expect(c.get('vectorStore')).toBeInstanceOf(InMemoryVectorStore);
    expect(c.get('memory')).toBeInstanceOf(MemoryStore);
    expect(c.get('agentRuntime')).toBeInstanceOf(AgentRuntime);
    expect(c.get('events')).toBeTruthy();
    expect(c.get('filesystem')).toBe(localFilesystem);
    expect(c.get('shellTool')).toBeTruthy();
  });

  it('skills 异步扫描（默认空路径 → 空注册表）', async () => {
    const c = await createVicoContainer();
    await c.boot();
    const skills = await (await c.resolve('skills')).listAll();
    expect(skills).toEqual([]);
  });

  it('容器内打 skill.loader 标签的服务被收集进 loaders', async () => {
    interface TestTokens extends VicoTokens {
      remoteSkillLoader: SkillLoader;
      dbSkillLoader: SkillLoader;
      plainService: string;
    }

    const c = await createVicoContainer<TestTokens>({
      setup: (container) => {
        // 同步工厂返回 loader 函数
        container.register('remoteSkillLoader', () => async () => [makeSkill('remote')], {
          tags: [SKILL_LOADER_TAG],
        });
        // 异步工厂返回 Promise<SkillLoader>
        container.register('dbSkillLoader', async () => () => Promise.resolve([makeSkill('db')]), {
          tags: [SKILL_LOADER_TAG],
        });
        // 未打标签的服务不应被收集
        container.register('plainService', () => 'plain');
      },
    });

    await c.boot();
    const skills = await (await c.resolve('skills')).listAll();
    expect(skills.map((s) => s.name)).toEqual(['remote', 'db']);
  });

  it('loader 抛错时 skills 视作空集（与 ToolRegistry 的动态来源容错一致）', async () => {
    interface TestTokens extends VicoTokens {
      badSkillLoader: SkillLoader;
    }

    const c = await createVicoContainer<TestTokens>({
      setup: (container) => {
        container.register(
          'badSkillLoader',
          () => async () => {
            throw new Error('remote skills unavailable');
          },
          { tags: [SKILL_LOADER_TAG] },
        );
      },
    });

    await c.boot();
    // 注册表对加载失败保留旧快照（首次视作空），不阻塞容器启动
    const skills = await (await c.resolve('skills')).listAll();
    expect(skills).toEqual([]);
  });

  it('skill.loader 标签的动态加载器按读取刷新，而不是启动时定型', async () => {
    interface TestTokens extends VicoTokens {
      remoteSkillLoader: SkillLoader;
    }

    let remote: Skill[] = [makeSkill('remote_a')];
    const c = await createVicoContainer<TestTokens>({
      setup: (container) => {
        container.register(
          'remoteSkillLoader',
          () => defineSkillLoader(async () => remote, { dynamic: true }),
          { tags: [SKILL_LOADER_TAG] },
        );
      },
    });
    await c.boot();

    const registry = await c.resolve('skills');
    expect((await registry.listAll()).map((s) => s.name)).toEqual(['remote_a']);

    remote = [makeSkill('remote_b')];
    expect((await registry.listAll()).map((s) => s.name)).toEqual(['remote_b']);
  });

  it('tools 装配内置工具，并收集 agent.tool 标签的额外工具', async () => {
    interface TestTokens extends VicoTokens {
      weatherTool: Tool;
      asyncExtraTool: Tool;
      internalTool: Tool;
    }

    const c = await createVicoContainer<TestTokens>({
      setup: (container) => {
        container.register('weatherTool', () => makeTool('weather'), { tags: [AGENT_TOOL_TAG] });
        // 异步工厂返回 Promise<Tool>
        container.register('asyncExtraTool', async () => makeTool('async_extra'), { tags: [AGENT_TOOL_TAG] });
        // 未打标签：不进入 extraTools
        container.register('internalTool', () => makeTool('internal'));
      },
    });

    await c.boot();
    const names = (await c.resolve('tools')).list().map((t) => t.name);
    expect(names).toContain('todo_write');    // 内置 basicTools
    expect(names).toContain('weather');       // 标签工具（注册顺序）
    expect(names).toContain('async_extra');   // 标签工具（异步工厂）
    expect(names).not.toContain('internal');  // 无标签不收集
  });

  it('tools 是通用工具集：不含 Agent 级 skill 工具', async () => {
    const c = await createVicoContainer();
    await c.boot();

    const names = (await c.resolve('tools')).list().map((t) => t.name);
    expect(names).toContain('todo_write');
    // skill 工具按 Agent 绑定的 skills 在装配层追加，容器级工具集不包含
    expect(names).not.toContain('skill_list');
    expect(names).not.toContain('skill_read');
  });

  it('tool.loader 标签的动态加载器由注册表按 turn 刷新，而不是启动时定型', async () => {
    interface LoaderTokens extends VicoTokens {
      remoteTools: unknown;
    }

    let names = ['remote_a'];
    const c = await createVicoContainer<LoaderTokens>({
      setup: (container) => {
        container.register(
          'remoteTools',
          () => defineToolLoader(async () => names.map((n) => makeTool(n)), { dynamic: true }),
          { tags: [TOOL_LOADER_TAG] },
        );
      },
    });
    await c.boot();

    const tools = await c.resolve('tools');
    await tools.resolve();
    expect(tools.has('remote_a')).toBe(true);

    names = ['remote_b'];
    await tools.resolve();
    expect(tools.has('remote_b')).toBe(true);
    expect(tools.has('remote_a')).toBe(false);
  });

  it('embedder 配置为 none 时禁用 episodic', async () => {
    const file = writeTempConfig('rag:\n  embedder: none\n');
    const c = await createVicoContainer({ configPath: file });
    await c.boot();
    expect(c.get('embedder')).toBeUndefined();
    expect(c.get('memory').episodic).toBeUndefined();
    rmSync(join(file, '..'), { recursive: true, force: true });
  });

  it('默认 embedder 启用 episodic', async () => {
    const c = await createVicoContainer();
    await c.boot();
    expect(c.get('embedder')).toBeTruthy();
    expect(c.get('memory').episodic).toBeTruthy();
  });

  it('storage 配置驱动后端选择（libsql / mysql / chroma）', async () => {
    const file = writeTempConfig(
      'storage:\n  thread: libsql\n  checkpoint: mysql\n  vector: chroma\n',
    );
    const c = await createVicoContainer({
      configPath: file,
      setup: (container) => {
        // 持久化后端所需的连接由使用方注入（测试注入占位对象即可，构造阶段不校验）
        container.register('db', () => ({}));
        container.register('client', () => ({}));
      },
    });

    await c.boot();
    expect(c.get('thread')).toBeInstanceOf(LibSqlThreadStore);
    expect(c.get('checkpointStore')).toBeInstanceOf(MysqlCheckpointStore);
    expect(c.get('vectorStore')).toBeInstanceOf(ChromaVectorStore);

    rmSync(join(file, '..'), { recursive: true, force: true });
  });

  it('storage 配置为 libsql 向量后端时选择 LibSQLVectorStore', async () => {
    const file = writeTempConfig('storage:\n  vector: libsql\n');
    const c = await createVicoContainer({
      configPath: file,
      setup: (container) => {
        container.register('client', () => ({}));
      },
    });

    await c.boot();
    expect(c.get('vectorStore')).toBeInstanceOf(LibSQLVectorStore);

    rmSync(join(file, '..'), { recursive: true, force: true });
  });

  it('storage 的 db_service 驱动连接 token 名（未注册对应 token 时按配置名报错）', async () => {
    const file = writeTempConfig('storage:\n  thread: libsql\n  db_service: mydb\n');
    const c = await createVicoContainer({
      configPath: file,
      setup: (container) => {
        // 注册默认 'db'，但配置指向 'mydb'：provider 应去 get 'mydb' 而非硬编码 'db'
        container.register('db', () => ({}));
      },
    });

    await c.boot();
    expect(() => c.get('thread')).toThrow(/Dependency not registered: mydb/);

    rmSync(join(file, '..'), { recursive: true, force: true });
  });
});

describe('vicoProviders', () => {
  it('按声明顺序导出领域 provider', () => {
    expect(vicoProviders).toHaveLength(8);
  });
});
