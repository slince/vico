// @vico/boot - 工具领域 provider（内置 + fs + shell + 记忆 + skill 工具装配）

import { ToolRegistry, type Tool, type ToolLoader } from '@vico/tool';
import { createMcpToolLoader } from '@vico/mcp';
import { buildTools } from '../lib/build-tools.js';
import { AGENT_TOOL_TAG, TOOL_LOADER_TAG, type VicoServiceProvider } from '../tokens.js';

/**
 * 工具 provider：注册 `tools` 服务（{@link ToolRegistry}，含静态工具与 loader）。
 *
 * 装配来源（与 Agent 无关的通用工具集）：
 * - 内置工具（basicTools）+ 浏览器工具；
 * - `filesystem`（fs 工具组）与 `shellTool`（bash/ssh 由 `bash` 配置段决定）；
 * - `memory.semantic` 存在时追加语义记忆更新工具；
 * - 容器内打了 `AGENT_TOOL_TAG`（`agent.tool`）标签的服务，按注册顺序
 *   `resolveByTag` 收集后作为 `extraTools` 追加（应用层自定义工具实例）；
 * - 容器内打了 `TOOL_LOADER_TAG`（`tool.loader`）标签的服务，收集为 `ToolLoader` 后交给注册表，
 *   由引擎在每个 turn 起始 `resolve()`：`dynamic: true` 重新执行，否则只跑一次。
 *
 * 刻意不在这里装配 skill 工具（`skill_list` / `skill_read`）：Skill 是 Agent 级绑定
 * 的子集，工具必须按 Agent 各自的 skills 构造，因此在 Agent 装配层用 `createSkillTools`
 * 追加，避免容器级单例工具把全局 Skill 暴露给只绑定了子集的 Agent。
 *
 * 容器级 `tools` 是单例，Agent 装配时用 {@link ToolRegistry.clone} 取独立副本再追加自己的工具，
 * 既共享 loader 状态，又不会把 Agent 级工具写回容器。
 *
 * 工厂为异步（fs/shell 可能异步构建），需通过 `resolve('tools')` 解析。
 * 标签服务在解析时才收集，因此使用方可在 `setup` 阶段补注册。
 */
export const toolProvider: VicoServiceProvider = {
  register(c) {
    c.register('tools', async ({ get }) => {
      const [tagTools, loaders, mcp] = await Promise.all([
        c.resolveByTag<Tool>(AGENT_TOOL_TAG),
        c.resolveByTag<ToolLoader>(TOOL_LOADER_TAG),
        get('mcp'),
      ]);

      const staticTools = buildTools({
        filesystem: get('filesystem'),
        shellTool: get('shellTool'),
        semanticMemory: get('memory').semantic,
        extraTools: tagTools,
      });

      // MCP server 的工具走 loader 而不是 staticTools：连接是懒建、可失败的，
      // 工具清单也可能随 server 变化，交给注册表统一按快照管理
      const allLoaders = mcp ? [...loaders, createMcpToolLoader(mcp)] : loaders;

      // loader 不在此处提前执行：交给注册表，按 dynamic 决定每 turn 刷新还是只跑一次
      return new ToolRegistry(staticTools, allLoaders);
    });
  },
};
