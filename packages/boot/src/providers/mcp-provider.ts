// @vico/boot - MCP 客户端领域 provider（连接池 + 工具 loader）

import { McpClientManager, type McpLogger, type McpServerConfig } from '@vico/mcp';
import { mcpSchema } from '../config/schemas/index.js';
import type { VicoServiceProvider } from '../tokens.js';

/**
 * MCP provider：声明 `mcp` 配置段，注册 `mcp` 连接池，并在 boot 阶段建连。
 *
 * 两阶段刻意分开：
 * - `register` 只绑定工厂。连接是副作用，不能放在工厂里——工厂在首次 `resolve('mcp')`
 *   时才执行，而首次解析可能发生在第一个 turn（`tools` 是懒构建的），
 *   那时同步建连会让首个 turn 被外部 server 拖住；
 * - `boot` 用 `resolve('mcp')` 取出实例并 `start()`，把建连放到应用启动阶段完成，
 *   turn 起始只读内存快照。
 *
 * `mcp.enabled` 为 false 时 token 解析为 undefined，`toolProvider` 据此跳过 loader，
 * 不产生任何连接；开启但清单为空时只建一个空连接池（零连接、零开销），
 * 让 server 侧能把运行时配置（DB 里的 server 清单）热灌进来。
 */
export const mcpProvider: VicoServiceProvider = {
  register(c) {
    c.registerConfig('mcp', mcpSchema);

    c.register('mcp', ({ get, getConfig }) => {
      const cfg = getConfig('mcp');
      if (!cfg.enabled) return undefined;

      // pino 的 debug(obj, msg) 与 McpLogger 语义一致，但参数类型是按 object 收窄的，
      // 这里包一层适配，避免把 pino 的 overload 泄漏进 @vico/mcp
      const logger = get('logger');
      const mcpLogger: McpLogger = {
        debug: (obj, msg) => logger.debug(obj as object, msg),
        info: (obj, msg) => logger.info(obj as object, msg),
        warn: (obj, msg) => logger.warn(obj as object, msg),
        error: (obj, msg) => logger.error(obj as object, msg),
      };

      return new McpClientManager({
        // schema 推断结构与 McpServerConfig 一致（transport 判别字段相同）
        servers: cfg.servers as McpServerConfig[],
        connectTimeoutMs: cfg.connect_timeout_ms,
        logger: mcpLogger,
        clientInfo: { name: 'vico', version: '0.1.0' },
      });
    });
  },

  async boot(c) {
    const manager = await c.resolve('mcp');
    // 单个 server 失败由 manager 内部吞掉并记状态，不会中断启动
    await manager?.start();
  },
};
