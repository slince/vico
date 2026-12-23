// @vico/mcp - ToolLoader 适配

import {defineToolLoader, type ToolLoader} from '@vico/tool';

import type {McpClientManager} from './client-manager.js';

export interface McpToolLoaderOptions {
  /** 只暴露这些 server 的工具；省略表示全部已连接 server */
  servers?: string[];
  /**
   * 是否每个 turn 重新读快照（默认 false）。
   *
   * 用 true 的场景：Agent 级装配（server 绑定可能在运行期变更）、
   * server 热重载后要让新工具立刻可见。读取的是内存快照，开销可忽略。
   */
  dynamic?: boolean;
}

/**
 * 把 MCP 工具包成 {@link ToolLoader}，供 `TOOL_LOADER_TAG` 注册。
 *
 * `dynamic` 刻意保持 false：工具集在一个 turn 内必须是稳定快照，
 * 频繁变化会让上游 prompt cache 失效、也会让审批判定和执行查找错位。
 * server 增删或工具变化通过 {@link McpClientManager.refresh} + 注册表重建触发，
 * 那是 P1 接 `subscriptions/listen` 之后的事，不是每 turn 重扫。
 *
 * 首次加载会等连接就绪，避免把空快照缓存进 registry。
 */
export function createMcpToolLoader(
  manager: McpClientManager,
  options: McpToolLoaderOptions = {},
): ToolLoader {
  return defineToolLoader(
    async () => {
      await manager.ready();
      return manager.tools(options.servers);
    },
    {dynamic: options.dynamic ?? false},
  );
}
