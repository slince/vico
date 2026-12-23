// MCP stdio server fixture —— 供 packages/mcp 的端到端测试使用。
// 刻意只依赖 @modelcontextprotocol/server + zod，正好覆盖 2026-07-28 规范（serveStdio 自行判定协议年代）。
// 注意：stdio 传输下 stdout 只能写协议消息，任何调试输出都必须走 stderr。

import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';

serveStdio(() => {
  const server = new McpServer(
    { name: 'vico-echo', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );

  // readOnlyHint: true —— 用来验证适配层把只读工具映射成 auto/readonly 策略
  server.registerTool(
    'echo',
    {
      description: '原样回显输入文本',
      inputSchema: z.object({ text: z.string() }),
      outputSchema: z.object({ echoed: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async ({ text }) => ({
      content: [{ type: 'text', text }],
      structuredContent: { echoed: text },
    }),
  );

  // 无 annotations —— 用来验证适配层默认按 mutation / always 处理
  server.registerTool(
    'sum',
    {
      description: '求两个数之和',
      inputSchema: z.object({ a: z.number(), b: z.number() }),
    },
    async ({ a, b }) => ({
      content: [{ type: 'text', text: String(a + b) }],
    }),
  );

  return server;
});
