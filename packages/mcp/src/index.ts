// @vico/mcp - MCP 客户端接入（连接池 + 工具适配 + loader）

export {McpClientManager, type McpClientManagerOptions, type McpServerTools} from './client-manager.js';
export {createMcpToolLoader, type McpToolLoaderOptions} from './loader.js';
export {probeMcpServer, type McpProbeResult} from './probe.js';
export {
  adaptMcpTool,
  adaptMcpTools,
  mcpToolName,
  normalizeCallResult,
  sanitizeToolSegment,
  type McpCallFn,
} from './tool-adapter.js';
export {
  silentMcpLogger,
  type McpHttpTransportConfig,
  type McpLogger,
  type McpServerConfig,
  type McpServerState,
  type McpServerStatus,
  type McpStdioTransportConfig,
} from './types.js';
