// @vico/boot - MCP provider 装配测试（配置段 → 连接池 → 工具注册表）

import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';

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
  it('未启用时不创建连接池', async () => {
    const c = await createVicoContainer();
    await c.boot();
    expect(c.get('mcp')).toBeUndefined();
  });

  it('启用后 boot 阶段建连，MCP 工具并入工具注册表', async () => {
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

    // tools 是懒构建的：解析时才执行 loader，MCP 工具走 loader 而非 staticTools
    const registry = await c.resolve('tools');
    await registry.resolve();
    expect(registry.get('mcp__echo__echo')).toBeDefined();
    expect(registry.get('mcp__echo__sum')?.kind).toBe('mutation');

    await manager?.close();
    cleanup(file);
  }, 30_000);
});
