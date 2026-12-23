// @vico/mcp - 单次试连（供配置界面「测试连接」使用，不进入连接池）

import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {StdioClientTransport, getDefaultEnvironment} from '@modelcontextprotocol/client/stdio';

import type {McpLogger, McpServerConfig} from './types.js';

/** 试连结果 */
export interface McpProbeResult {
  ok: boolean;
  /** 成功时的工具清单（只保留名字与描述，供界面展示） */
  tools: {name: string; description?: string}[];
  /** 失败时的原因 */
  error?: string;
  /** 握手 + listTools 耗时 */
  durationMs: number;
}

const DEFAULT_PROBE_TIMEOUT_MS = 15_000;

/**
 * 临时连一个 MCP server 并列出工具，然后立即断开。
 *
 * 刻意不复用 {@link McpClientManager}：试连是配置界面的动作，语义是「连一次看看」，
 * 既不该改写连接池状态，也不该在用户填错时污染正在为模型服务的 server 集合。
 *
 * @param config - 待试连的 server 配置
 * @param options - 超时与日志
 * @returns 试连结果，失败不抛错
 */
export async function probeMcpServer(
  config: McpServerConfig,
  options: {timeoutMs?: number; logger?: McpLogger} = {},
): Promise<McpProbeResult> {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

  const client = new Client(
    {name: 'vico-probe', version: '0.1.0'},
    {versionNegotiation: {mode: 'auto'}, inputRequired: {autoFulfill: false}},
  );

  let timer: NodeJS.Timeout | undefined;
  try {
    const transport =
      config.transport.type === 'http'
        ? new StreamableHTTPClientTransport(new URL(config.transport.url), {
            requestInit: {headers: config.transport.headers ?? {}},
          })
        : new StdioClientTransport({
            command: config.transport.command,
            args: config.transport.args ?? [],
            env: {...getDefaultEnvironment(), ...(config.transport.env ?? {})},
            ...(config.transport.cwd ? {cwd: config.transport.cwd} : {}),
            stderr: 'pipe',
          });

    await Promise.race([
      client.connect(transport),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`连接超时（${timeoutMs}ms）`)), timeoutMs);
      }),
    ]);

    const {tools} = await client.listTools();
    return {
      ok: true,
      tools: tools.map((tool) => ({
        name: tool.name,
        ...(tool.description ? {description: tool.description} : {}),
      })),
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    options.logger?.debug({server: config.name, err: message}, 'MCP 试连失败');
    return {ok: false, tools: [], error: message, durationMs: Date.now() - startedAt};
  } finally {
    if (timer) clearTimeout(timer);
    await client.close().catch(() => {});
  }
}
