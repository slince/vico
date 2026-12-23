// @vico/boot - MCP 客户端配置段（传输方式 + server 清单）

import { z } from 'zod';

/** stdio 传输：本地子进程，随 Vico 启停 */
const stdioTransportSchema = z.object({
  type: z.literal('stdio'),
  /** 可执行文件（npx / node / 绝对路径） */
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  /** 额外环境变量，与进程默认环境合并 */
  env: z.record(z.string(), z.string()).default({}),
  cwd: z.string().optional(),
});

/** Streamable HTTP 传输：远程服务（2026-07-28 起协议无状态，无需粘性会话） */
const httpTransportSchema = z.object({
  type: z.literal('http'),
  url: z.string().min(1),
  /** 每次请求都带的头，如静态 API Key；不会进入模型上下文 */
  headers: z.record(z.string(), z.string()).default({}),
});

/** MCP 客户端配置：总开关 + 连接超时 + server 清单 */
export const mcpSchema = z.object({
  /**
   * MCP 能力总开关：关闭时整个装配短路，不产生连接与工具。
   *
   * 默认开启——server 清单是运行时数据（DB），不该逼用户先改部署配置再加 server；
   * 清单为空时零连接零开销。
   */
  enabled: z.boolean().default(true),
  /** 单次连接（握手 + 首次 tools/list）超时 */
  connect_timeout_ms: z.number().default(15000),
  servers: z
    .array(
      z.object({
        /** 唯一名，工具名前缀 `mcp__{name}__` 取自它 */
        name: z.string().min(1),
        enabled: z.boolean().default(true),
        transport: z.discriminatedUnion('type', [stdioTransportSchema, httpTransportSchema]),
      }),
    )
    .default([]),
});
