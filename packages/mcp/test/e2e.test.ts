// @vico/mcp - 端到端测试：真实 stdio MCP server → 连接池 → 工具适配 → 调用

import {fileURLToPath} from 'node:url';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';

import {McpClientManager} from '../src/client-manager.js';
import {createMcpToolLoader} from '../src/loader.js';
import type {McpServerConfig} from '../src/types.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/echo-server.mjs', import.meta.url));

const servers: McpServerConfig[] = [
  {
    name: 'echo',
    transport: {type: 'stdio', command: process.execPath, args: [FIXTURE]},
  },
];

describe('MCP stdio 端到端', () => {
  let manager: McpClientManager;

  beforeAll(async () => {
    manager = new McpClientManager({servers, connectTimeoutMs: 20_000});
    await manager.start();
  }, 30_000);

  afterAll(async () => {
    await manager?.close();
  });

  it('启动后单 server 就绪并列出工具', () => {
    const [status] = manager.status();
    expect(status.state).toBe('ready');
    expect(status.toolCount).toBe(2);
  });

  it('工具名带 server 前缀，只读/写策略按 annotations 分流', () => {
    const tools = new Map(manager.tools().map((tool) => [tool.name, tool]));

    const echo = tools.get('mcp__echo__echo');
    expect(echo).toBeDefined();
    expect(echo?.kind).toBe('readonly');
    expect(echo?.policy).toBe('auto');
    expect(echo?.description).toContain('[mcp:echo]');

    const sum = tools.get('mcp__echo__sum');
    expect(sum?.kind).toBe('mutation');
    expect(sum?.policy).toBe('always');
  });

  it('调用只读工具返回 structuredContent', async () => {
    const echo = manager.tools().find((tool) => tool.name === 'mcp__echo__echo');
    const result = await echo?.execute({args: {text: '你好'}} as never);
    expect(result).toEqual({echoed: '你好'});
  });

  it('调用无 outputSchema 的工具返回文本内容', async () => {
    const sum = manager.tools().find((tool) => tool.name === 'mcp__echo__sum');
    const result = await sum?.execute({args: {a: 1, b: 2}} as never);
    expect(result).toBe('3');
  });

  it('tool loader 产出同一套工具（供 ToolRegistry 使用）', async () => {
    const loader = createMcpToolLoader(manager);
    const loaded = await loader();
    expect(loaded.map((tool) => tool.name).sort()).toEqual([
      'mcp__echo__echo',
      'mcp__echo__sum',
    ]);
  });
});

describe('MCP 运行时重配', () => {
  const single = (name: string): McpServerConfig => ({
    name,
    transport: {type: 'stdio', command: process.execPath, args: [FIXTURE]},
  });

  it('新增 server 后工具集扩大，移除后收缩，状态同步', async () => {
    const manager = new McpClientManager({servers: [single('alpha')], connectTimeoutMs: 20_000});
    await manager.start();
    expect(manager.tools().map((t) => t.name).sort()).toEqual([
      'mcp__alpha__echo',
      'mcp__alpha__sum',
    ]);

    // 加一个：只连新增，alpha 的连接保持
    await manager.reconfigure([single('alpha'), single('beta')]);
    expect(manager.status().map((s) => [s.name, s.state])).toEqual([
      ['alpha', 'ready'],
      ['beta', 'ready'],
    ]);
    expect(manager.tools()).toHaveLength(4);

    // 减一个：beta 断开并从状态表消失
    await manager.reconfigure([single('alpha')]);
    expect(manager.status().map((s) => s.name)).toEqual(['alpha']);
    expect(manager.tools().map((t) => t.name).every((n) => n.startsWith('mcp__alpha__'))).toBe(true);

    await manager.close();
  }, 40_000);

  it('停用不删除：保留状态行但不再暴露工具', async () => {
    const manager = new McpClientManager({servers: [single('alpha')], connectTimeoutMs: 20_000});
    await manager.start();

    await manager.reconfigure([{...single('alpha'), enabled: false}]);
    expect(manager.status()[0].state).toBe('idle');
    expect(manager.tools()).toHaveLength(0);

    await manager.reconfigure([single('alpha')]);
    expect(manager.status()[0].state).toBe('ready');
    expect(manager.tools()).toHaveLength(2);

    await manager.close();
  }, 40_000);

  it('单个 server 连失败只标记自己', async () => {
    const manager = new McpClientManager({servers: [single('alpha')], connectTimeoutMs: 20_000});
    await manager.start();

    await manager.reconfigure([
      single('alpha'),
      {name: 'broken', transport: {type: 'stdio', command: '/nonexistent/mcp-server'}},
    ]);
    const status = new Map(manager.status().map((s) => [s.name, s]));
    expect(status.get('alpha')?.state).toBe('ready');
    expect(status.get('broken')?.state).toBe('error');
    // 失败 server 的工具缺席，不污染 alpha
    expect(manager.tools()).toHaveLength(2);

    await manager.close();
  }, 40_000);
});
