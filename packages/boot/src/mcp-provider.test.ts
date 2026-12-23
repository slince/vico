// @vico/boot - MCP provider 装配测试（配置段 → 连接池 → 工具注册表）

import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';

import {createMcpToolLoader} from '@vico/mcp';

import {createVicoContainer} from './bootstrap.js';

/** packages/mcp 的 stdio fixture server（复用同一份，避免两份假实现漂移） */
const FIXTURE = fileURLToPath(
  new URL('../../mcp/test/fixtures/echo-server.mjs', import.meta.url),
);

/** 写一个临时配置文件并返回其路径 */
function writeTempConfig(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'vico-mcp-boot-'));
  const file = join(dir, 'config.yaml');
  writeFileSync(file, content, 'utf-8');
  return file;
}

function cleanup(file: string): void {
  rmSync(join(file, '..'), {recursive: true, force: true});
}

describe('mcp provider', () => {
  it('默认开启：清单为空时只有空连接池，不产生 MCP 工具', async () => {
    const c = await createVicoContainer();
    await c.boot();
    expect(c.get('mcp')).toBeDefined();
    expect(c.get('mcp')?.tools()).toEqual([]);

    const registry = await c.resolve('tools');
    await registry.resolve();
    expect(registry.list().filter((t) => t.name.startsWith('mcp__'))).toEqual([]);
  });

  it('总开关关闭时不创建连接池', async () => {
    const file = writeTempConfig('mcp:\n  enabled: false\n');
    const c = await createVicoContainer({configPath: file});
    await c.boot();
    expect(c.get('mcp')).toBeUndefined();
    cleanup(file);
  });

  it('启用后 boot 阶段建连，MCP 工具由 Agent 级 loader 追加（环境级注册表不含）', async () => {
    const file = writeTempConfig(
      [
        'mcp:',
        '  enabled: true',
        '  servers:',
        '    - name: echo',
        '      transport:',
        '        type: stdio',
        `        command: ${process.execPath}`,
        `        args: ['${FIXTURE}']`,
        '',
      ].join('\n'),
    );
    const c = await createVicoContainer({configPath: file});
    await c.boot();

    const manager = c.get('mcp');
    expect(manager).toBeDefined();
    expect(manager?.status()[0].state).toBe('ready');

    // 环境级注册表刻意不含 MCP 工具：可见 server 由每 Agent 的 agent_mcp_servers 决定，
    // 容器级单例会把全部 MCP 工具暴露给所有 Agent
    const registry = await c.resolve('tools');
    await registry.resolve();
    expect(registry.list().filter((t) => t.name.startsWith('mcp__'))).toEqual([]);

    // Agent 装配路径：clone 时追加各自的 MCP loader（不写回环境级注册表）
    const all = registry.clone([createMcpToolLoader(manager!)]);
    await all.resolve();
    expect(all.get('mcp__echo__echo')).toBeDefined();
    expect(all.get('mcp__echo__sum')?.kind).toBe('mutation');

    // 绑定了不存在的 server 时，该 Agent 一个 MCP 工具都看不到
    const none = registry.clone([createMcpToolLoader(manager!, {servers: ['nope']})]);
    await none.resolve();
    expect(none.list().filter((t) => t.name.startsWith('mcp__'))).toEqual([]);
    expect(registry.list().filter((t) => t.name.startsWith('mcp__'))).toEqual([]);

    await manager?.close();
    cleanup(file);
  }, 30_000);
});
