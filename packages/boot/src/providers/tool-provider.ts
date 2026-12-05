// @vico/boot - 工具领域 provider（内置 + fs + shell + 记忆 + skill 工具装配）

import type { Tool } from '@vico/tool';
import { buildTools } from '../lib/build-tools.js';
import { AGENT_TOOL_TAG, type VicoServiceProvider } from '../tokens.js';

/**
 * 工具 provider：注册 `tools` 服务（`buildTools` 装配结果）。
 *
 * 装配来源（与 Agent 无关的通用工具集）：
 * - 内置工具（basicTools）+ 浏览器工具；
 * - `filesystem`（fs 工具组）与 `shellTool`（bash/ssh 由 `bash` 配置段决定）；
 * - `memory.semantic` 存在时追加语义记忆更新工具；
 * - 容器内打了 `AGENT_TOOL_TAG`（`agent.tool`）标签的服务，按注册顺序
 *   `resolveByTag` 收集后作为 `extraTools` 追加（应用层自定义工具）。
 *
 * 刻意不在这里装配 skill 工具（`skill_list` / `skill_read`）：Skill 是 Agent 级绑定
 * 的子集，工具必须按 Agent 各自的 skills 构造，因此在 Agent 装配层用 `createSkillTools`
 * 追加，避免容器级单例工具把全局 Skill 暴露给只绑定了子集的 Agent。
 *
 * 工厂为异步（fs/shell 可能异步构建），需通过 `resolve('tools')` 解析。
 * 标签工具在解析时才收集，因此使用方可在 `setup` 阶段补注册。
 */
export const toolProvider: VicoServiceProvider = {
  register(c) {
    c.register('tools', async ({ get }) => {
      const extraTools = await c.resolveByTag<Tool>(AGENT_TOOL_TAG);

      return buildTools({
        filesystem: get('filesystem'),
        shellTool: get('shellTool'),
        semanticMemory: get('memory').semantic,
        extraTools,
      });
    });
  },
};