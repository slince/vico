// @vico/boot - 依赖 token 映射与容器/provider 类型别名

import type { ContextProcessor } from '@vico/context';
import type { Container, ServiceProvider } from '@vico/di';
import type { AgentRuntime, TurnEvent } from '@vico/agent';
import type { CheckpointPurge, CheckpointStore } from '@vico/checkpoint';
import type { EventRecorder } from '@vico/events';
import type { MemoryStore } from '@vico/memory';
import type { Embedder, VectorStore } from '@vico/rag';
import type { Filesystem } from '@vico/fs';
import type { Skill } from '@vico/skill';
import type { Tool } from '@vico/tool';
import type { ThreadStore } from '@vico/thread';
import type { Logger } from 'pino';
import type { VicoConfigKeys } from './config/keys.js';

/**
 * Vico Agent Framework 依赖 token 映射：token 名 → 实例类型。
 *
 * 只声明 framework 核心抽象（对应 packages/ 下各子包的能力）；数据库连接、
 * HTTP 服务、认证等应用层依赖由使用方自行扩展。
 */
export interface VicoTokens {
  /** 结构化日志实例（pino） */
  logger: Logger;
  /** 事件广播器（turn 级事件） */
  events: EventRecorder<TurnEvent>;
  /** 线程存储 */
  thread: ThreadStore;
  /** checkpoint 存储 */
  checkpointStore: CheckpointStore;
  /** checkpoint 版本链 TTL 清理器（后台定时清理） */
  checkpointPurge: CheckpointPurge;
  /** 嵌入器（配置为 "none" 时禁用，值为 undefined） */
  embedder: Embedder | undefined;
  /** 向量存储 */
  vectorStore: VectorStore;
  /** 三层记忆存储 */
  memory: MemoryStore;
  /** 扫描加载后的 Skill 列表（`scan_paths` 扫描 + 打 `skill.loader` 标签的自定义 loader 合并） */
  skills: Skill[];
  /** 默认工作空间路径（fs.base_path 展开 `~` 并解析为绝对路径） */
  workspace: string;
  /** 文件系统实现（fs 工具组注入用，默认本地文件系统） */
  filesystem: Filesystem;
  /** 文件系统工具选择上下文处理器（打 agent.context-processor 标签，createIfAbsent 按标签取出注入 Agent） */
  fsToolSelectionProcessor: ContextProcessor;
  /** shell 命令执行工具（bash.backend 决定 local 自动选择 / ssh 远端执行） */
  shellTool: Tool;
  /** 通用工具列表（内置 + fs + shell + 浏览器 + 记忆 + 打 `agent.tool` 标签的应用层工具；不含 Agent 级 skill 工具） */
  tools: Tool[];
  /** Agent 运行时（LRU 缓存） */
  agentRuntime: AgentRuntime;
  /** 持久化后端数据库连接（libsql/mysql 的 drizzle db），由使用方注入；memory 后端无需。token 名可由 storage.db_service 覆盖 */
  db: unknown;
  /** 向量存储客户端（libsql 的 Client 或 chroma 的 ChromaClient），由使用方注入；memory 后端无需。token 名可由 storage.client_service 覆盖 */
  client: unknown;
}

/** Vico 容器类型：配置全部走 registerConfig/load */
export type VicoContainer = Container<VicoTokens, VicoConfigKeys>;

/**
 * 自定义 Skill 加载器的服务标签。
 *
 * 使用方在容器里注册 `SkillLoader` 时打上该标签（`tags: [SKILL_LOADER_TAG]`），
 * `skills` 服务在解析时用 `resolveByTag(SKILL_LOADER_TAG)` 收集并按注册顺序
 * 传入 `buildSkills` 的 `loaders`，与 `skills.scan_paths` 扫描结果合并。
 *
 * @example
 * ```ts
 * setup: (c) => {
 *   c.register('remoteSkills', () => fetchRemoteSkills, { tags: [SKILL_LOADER_TAG] });
 * }
 * ```
 */
export const SKILL_LOADER_TAG = 'skill.loader';

/**
 * 应用层自定义工具的服务标签。
 *
 * 使用方在容器里注册 `Tool` 时打上该标签（`tags: [AGENT_TOOL_TAG]`），
 * `tools` 服务在解析时用 `resolveByTag(AGENT_TOOL_TAG)` 收集并按注册顺序
 * 作为 `extraTools` 传入 `buildTools`，追加在内置/fs/shell/浏览器/记忆/skill 工具之后。
 *
 * @example
 * ```ts
 * setup: (c) => {
 *   c.register('weatherTool', () => weatherTool, { tags: [AGENT_TOOL_TAG] });
 * }
 * ```
 */
export const AGENT_TOOL_TAG = 'agent.tool';

/**
 * 自定义工具加载器的服务标签。
 *
 * 与 `SKILL_LOADER_TAG` 对称：使用方在容器里注册 `ToolLoader`（`() => Promise<Tool[]>`，
 * 可用 `defineToolLoader` 标注 `dynamic`）时打上该标签，`tools` 服务在解析时用
 * `resolveByTag(TOOL_LOADER_TAG)` 收集并按注册顺序执行，结果与 `AGENT_TOOL_TAG` 的工具一起
 * 追加到内置/fs/shell/浏览器/记忆工具之后。
 *
 * 注意：容器级 `tools` 是单例，loader 只在 `tools` 首次解析时执行一次。
 * 需要「每个 turn 刷新」的动态来源，请自行构造 `ToolRegistry`（loader 标 `dynamic: true`）
 * 后经 `AgentConfig.tools` 传入。
 *
 * @example
 * ```ts
 * setup: (c) => {
 *   c.register('mcpTools', () => defineToolLoader(fetchMcpTools), { tags: [TOOL_LOADER_TAG] });
 * }
 * ```
 */
export const TOOL_LOADER_TAG = 'tool.loader';

/** Vico 领域 provider 类型（register 绑定依赖，boot 执行初始化副作用） */
export type VicoServiceProvider = ServiceProvider<VicoTokens, VicoConfigKeys>;
