// @vico/mcp - MCP 客户端连接池

import {
  Client,
  StreamableHTTPClientTransport,
  type Tool as McpTool,
} from '@modelcontextprotocol/client';
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from '@modelcontextprotocol/client/stdio';

import type {Tool} from '@vico/tool';

import {
  silentMcpLogger,
  type McpLogger,
  type McpServerConfig,
  type McpServerState,
  type McpServerStatus,
} from './types.js';
import {adaptMcpTools, normalizeCallResult} from './tool-adapter.js';

/** 单次连接（含握手 + 首次 tools/list）的超时 */
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

/** stderr 行缓冲上限：防止 server 输出无换行巨量内容把内存吃满 */
const MAX_STDERR_BUFFER = 8 * 1024;

export interface McpClientManagerOptions {
  servers: McpServerConfig[];
  /** 客户端自报身份，会出现在 server 侧日志里 */
  clientInfo?: {name: string; version: string};
  logger?: McpLogger;
  connectTimeoutMs?: number;
}

interface ServerHandle {
  client: Client;
  tools: McpTool[];
}

/** 一个 server 的工具集快照 */
export interface McpServerTools {
  server: string;
  tools: McpTool[];
}

/**
 * MCP 客户端连接池。
 *
 * 设计要点：连接与工具列表都在这里做，`ToolLoader` 只读内存快照。
 * 因为 ToolRegistry 在每个 turn 起始调用 `resolve()`，loader 里绝不能做
 * 建连、探活、`tools/list` 这类会阻塞的动作，否则 turn 启动就会被外部服务拖住。
 *
 * 单个 server 失败不影响其他 server，也不影响 Vico 启动：状态记为 error，
 * 它的工具直接缺席，UI 可以据此标红。
 */
export class McpClientManager {
  private readonly options: McpClientManagerOptions;
  private readonly logger: McpLogger;
  private readonly handles = new Map<string, ServerHandle>();
  private readonly statuses = new Map<string, McpServerStatus>();
  private startPromise?: Promise<void>;

  constructor(options: McpClientManagerOptions) {
    this.options = options;
    this.logger = options.logger ?? silentMcpLogger;
    for (const server of options.servers) {
      if (server.enabled === false) continue;
      this.statuses.set(server.name, {
        name: server.name,
        state: 'idle',
        transport: server.transport.type,
        toolCount: 0,
      });
    }
  }

  /** 启动全部连接。幂等，重复调用返回同一个 promise。 */
  start(): Promise<void> {
    this.startPromise ??= this.connectAll();
    return this.startPromise;
  }

  /**
   * 等首次连接结束（含失败的 server）。
   *
   * loader 在首次解析前必须 await 它，否则会拿到空快照并被 registry 缓存下来，
   * 之后再也不会有工具。
   */
  async ready(): Promise<void> {
    await this.start();
  }

  /** 全部已连接 server 的工具快照，可按 server 名过滤 */
  snapshot(serverNames?: string[]): McpServerTools[] {
    const wanted = serverNames ? new Set(serverNames) : undefined;
    const result: McpServerTools[] = [];
    for (const [server, handle] of this.handles) {
      if (wanted && !wanted.has(server)) continue;
      result.push({server, tools: handle.tools});
    }
    return result;
  }

  /** 直接把已连接的 MCP 工具适配成 Vico Tool */
  tools(serverNames?: string[]): Tool[] {
    return this.snapshot(serverNames).flatMap(({server, tools}) =>
      adaptMcpTools(server, tools, (srv, tool, args) => this.callTool(srv, tool, args)),
    );
  }

  /** 状态快照，供 UI / 健康检查 */
  status(): McpServerStatus[] {
    return [...this.statuses.values()];
  }

  /**
   * 重新拉取某个 server（或全部）的工具列表。
   *
   * 连接断了会重连；连接还在就只刷新 `tools/list`。
   */
  async refresh(serverName?: string): Promise<void> {
    const targets = serverName
      ? this.options.servers.filter((s) => s.name === serverName)
      : this.options.servers.filter((s) => s.enabled !== false);
    await Promise.all(targets.map((server) => this.connect(server)));
  }

  /** 转发一次工具调用 */
  async callTool(server: string, tool: string, args: unknown): Promise<unknown> {
    const handle = this.handles.get(server);
    if (!handle) {
      throw new Error(`MCP server 未连接：${server}`);
    }
    const result = await handle.client.callTool({
      name: tool,
      arguments: (args ?? {}) as Record<string, unknown>,
    });
    return normalizeCallResult(result);
  }

  /** 断开全部连接（stdio 子进程随之退出） */
  async close(): Promise<void> {
    const closing = [...this.handles.values()].map((handle) =>
      handle.client.close().catch((error: unknown) => {
        this.logger.debug({err: error}, '关闭 MCP 连接时出错');
      }),
    );
    this.handles.clear();
    this.startPromise = undefined;
    for (const status of this.statuses.values()) {
      this.statuses.set(status.name, {...status, state: 'idle', toolCount: 0});
    }
    await Promise.all(closing);
  }

  private async connectAll(): Promise<void> {
    const servers = this.options.servers.filter((s) => s.enabled !== false);
    // 不 throw：任一 server 失败只影响它自己的工具
    await Promise.all(servers.map((server) => this.connect(server)));
  }

  private async connect(config: McpServerConfig): Promise<void> {
    await this.disconnect(config.name);
    this.patchStatus(config.name, {
      state: 'connecting',
      toolCount: 0,
      error: undefined,
    });

    const client = new Client(
      this.options.clientInfo ?? {name: 'vico', version: '0.1.0'},
      {
        // 'auto'：先用 server/discover 探测 2026-07-28 无状态协议，
        // 服务端不支持时自动退回 2025 的 initialize 握手，一套代码同时兼容新老 server
        versionNegotiation: {mode: 'auto'},
        // Vico 没有 elicitation / sampling 处理器。关掉自动补齐，
        // 让 input_required 以显式错误暴露，而不是被静默填成一个空回答
        inputRequired: {autoFulfill: false},
      },
    );

    try {
      const transport = this.createTransport(config);
      await withTimeout(
        client.connect(transport),
        this.options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
        `连接 MCP server「${config.name}」超时`,
      );
      const {tools} = await client.listTools();
      this.handles.set(config.name, {client, tools});
      this.patchStatus(config.name, {
        state: 'ready',
        toolCount: tools.length,
        connectedAt: Date.now(),
        error: undefined,
      });
      this.logger.info(
        {server: config.name, tools: tools.map((t) => t.name)},
        'MCP server 已连接',
      );
    } catch (error) {
      await client.close().catch(() => {});
      const message = error instanceof Error ? error.message : String(error);
      this.patchStatus(config.name, {state: 'error', toolCount: 0, error: message});
      this.logger.warn(
        {server: config.name, err: message},
        'MCP server 连接失败，其工具不会加入工具集',
      );
    }
  }

  private async disconnect(serverName: string): Promise<void> {
    const existing = this.handles.get(serverName);
    if (!existing) return;
    this.handles.delete(serverName);
    await existing.client.close().catch(() => {});
  }

  private createTransport(config: McpServerConfig) {
    if (config.transport.type === 'http') {
      return new StreamableHTTPClientTransport(new URL(config.transport.url), {
        requestInit: {headers: config.transport.headers ?? {}},
      });
    }

    const transport = new StdioClientTransport({
      command: config.transport.command,
      args: config.transport.args,
      // 显式传 env 会整体替换默认值，这里与默认环境合并，
      // 否则配了自定义变量的 server 会连 PATH 都拿不到，npx 直接起不来
      env: config.transport.env
        ? {...getDefaultEnvironment(), ...config.transport.env}
        : undefined,
      cwd: config.transport.cwd,
      // 接管 stderr：默认 'inherit' 会直接混进 Vico 自己的日志
      stderr: 'pipe',
    });
    this.pipeStderr(config.name, transport);
    return transport;
  }

  /** 把子进程 stderr 按行转成 debug 日志，加 server 前缀 */
  private pipeStderr(serverName: string, transport: StdioClientTransport): void {
    const stream = transport.stderr;
    if (!stream) return;
    let buffer = '';
    stream.on('data', (chunk: unknown) => {
      buffer += String(chunk);
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line) this.logger.debug({server: serverName}, `[mcp stderr] ${line}`);
        index = buffer.indexOf('\n');
      }
      // 长时间没有换行的输出不无限堆积
      if (buffer.length > MAX_STDERR_BUFFER) buffer = '';
    });
  }

  private patchStatus(
    serverName: string,
    patch: Partial<McpServerStatus> & {state: McpServerState},
  ): void {
    const current = this.statuses.get(serverName);
    if (!current) return;
    this.statuses.set(serverName, {...current, ...patch});
  }
}

/** 给任意 promise 加超时，超时即拒绝（连接阶段的兜底） */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
