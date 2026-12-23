// @vico/mcp - 配置与状态类型定义

/** stdio 传输：本地子进程，随 Vico 启停 */
export interface McpStdioTransportConfig {
  type: 'stdio';
  /** 可执行文件，如 `npx` / `node` / 绝对路径 */
  command: string;
  args?: string[];
  /** 额外环境变量，与进程环境合并 */
  env?: Record<string, string>;
  /** 子进程工作目录，默认继承 Vico 进程 */
  cwd?: string;
}

/** Streamable HTTP 传输：远程服务，2026-07-28 起协议无状态，无需粘性会话 */
export interface McpHttpTransportConfig {
  type: 'http';
  url: string;
  /** 每次请求都带的头，如静态 API Key；凭据不进模型上下文 */
  headers?: Record<string, string>;
}

/** 单个 MCP server 配置 */
export interface McpServerConfig {
  /** 唯一名，工具名前缀取自它，`[a-z0-9_-]` 之外会被清洗 */
  name: string;
  enabled?: boolean;
  transport: McpStdioTransportConfig | McpHttpTransportConfig;
}

/** server 连接状态 */
export type McpServerState = 'idle' | 'connecting' | 'ready' | 'error';

/** 供 UI / 健康检查读取的状态快照 */
export interface McpServerStatus {
  name: string;
  state: McpServerState;
  transport: 'stdio' | 'http';
  toolCount: number;
  /** state 为 error 时的原因（不含凭据） */
  error?: string;
  /** 最近一次成功拿到工具列表的时间戳（Unix ms） */
  connectedAt?: number;
}

/** 最小日志接口，避免对 pino 形成硬依赖 */
export interface McpLogger {
  debug(obj: unknown, msg?: string): void;
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

/** 不带日志的默认实现 */
export const silentMcpLogger: McpLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};
