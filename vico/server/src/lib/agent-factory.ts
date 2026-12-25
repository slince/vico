/**
 * AgentFactory — 组合 DB 配置查询、Agent 装配与 Vico Runtime 注册。
 *
 * 依赖全部构造注入（见 services-provider.ts）：不持有容器，只接收自己直接用到的
 * 运行时实例、环境级技能/工具来源与配置切片。
 */
import { memorySchema, modelSchema, type VicoTokens } from '@vico/boot';
import type { z } from 'zod';
import {
  createAgent,
  type Agent,
  type AgentConfig,
  type AgentRuntime,
} from '@vico/agent';
import type { CheckpointStore } from '@vico/checkpoint';
import type { ContextProcessor } from '@vico/context';
import type { CompactionSettings } from '@vico/compaction';
import type { Filesystem } from '@vico/fs';
import { createMcpToolLoader, type McpClientManager } from '@vico/mcp';
import { createSkillTools, defineSkillLoader, type SkillRegistry } from '@vico/skill';
import type { ThreadStore } from '@vico/thread';
import type { ToolRegistry } from '@vico/tool';
import { loadAgentSkills } from '../agent/agent-skill-loader.js';
import type { AgentManager } from '../services/agent/agent-manager.js';
import type { McpServerManager } from '../services/mcp/mcp-server-manager.js';
import type { AgentRuntimeConfig } from '../services/agent/types.js';

// server 未直接依赖 @vico/events / @vico/memory，这两个实例的类型从 token 映射取（同一来源）。
type MemoryStore = VicoTokens['memory'];
type TurnEventRecorder = VicoTokens['events'];

type MemoryConfig = z.infer<typeof memorySchema>;

/** 全局模型默认配置切片（默认上下文窗口） */
type ModelConfig = z.infer<typeof modelSchema>;

/** config.yaml 的 snake_case compaction 配置 → core CompactionSettings（camelCase） */
function toCompactionSettings(raw: MemoryConfig['compaction']): Partial<CompactionSettings> | undefined {
  if (!raw) return undefined;
  return {
    auto: raw.auto,
    thresholdRatio: raw.threshold_ratio,
    headroomTokens: raw.headroom_tokens,
    retainRatio: raw.retain_ratio,
    retainTokens: raw.retain_tokens,
    summarizationProvider: raw.summarization_provider,
    summarizationModel: raw.summarization_model,
    maxTokens: raw.max_tokens,
  };
}

/**
 * `createIfAbsent` 的 factory 能提供的配置 — 仅 Agent 自身的声明式描述。
 *
 * 技能/工具/上下文处理器与 memory/thread/events/checkpointStore 由 {@link AgentFactory}
 * 在装配时注入，不是 factory 的职责，故从类型上剔除，避免调用方误以为可以传入。
 */
export type AgentInitConfig = Omit<
  AgentConfig,
  'skills' | 'tools' | 'processors' | 'memory' | 'thread' | 'events' | 'checkpointStore'
>;

/**
 * Agent 运行环境依赖 — 装配 Agent 时用到的全部环境级实例与扩展点。
 *
 * 由 services-provider 一次性注入（异步服务在这里已解析成实例）；`createIfAbsent`
 * 只做派生：注册表 clone 出每 Agent 的副本，其余实例直接复用。
 */
export interface AgentFactoryEnvironment {
  /** Agent 实例缓存（LRU）与注册入口 */
  runtime: AgentRuntime;
  /** 文件系统实现（skill_read 与个人技能目录扫描） */
  filesystem: Filesystem;
  /** 记忆存储 */
  memory: MemoryStore;
  /** 会话存储 */
  thread: ThreadStore;
  /** Checkpoint 存储 */
  checkpointStore: CheckpointStore;
  /** 回合事件记录器 */
  events: TurnEventRecorder;
  /** 环境级技能注册表（每 Agent 装配时 clone 出带个人技能 loader 的副本） */
  skills: SkillRegistry;
  /** 环境级工具注册表（每 Agent 装配时 clone 出副本再追加 skill 工具） */
  tools: ToolRegistry;
  /** 按 `agent.context-processor` 标签注入的上下文处理器 */
  contextProcessors: ContextProcessor[];
  /** MCP 连接池（未启用 MCP 时为 undefined，此时不装配 MCP loader） */
  mcp?: McpClientManager;
  /** MCP 配置服务，用于解析该 Agent 可见的 server 绑定 */
  mcpServers?: McpServerManager;
}

/**
 * Agent 实例工厂。
 *
 * `create` 按 agentId 查运行时配置、经 {@link createIfAbsent} 装配并复用全局 LRU 缓存。
 *
 * 技能与工具不按 Agent 绑定：统一取环境级注册表（由 `skills` / `tools` 工厂提供），
 * 技能再叠加该 Agent 的个人技能目录。
 */
export class AgentFactory {
  constructor(
    private readonly agentManager: AgentManager,
    private readonly environment: AgentFactoryEnvironment,
    private readonly memoryConfig: MemoryConfig,
    private readonly modelConfig: ModelConfig,
  ) {}

  /**
   * 获取或注册 Vico Agent 实例（不存在则创建，全局缓存）。
   */
  async create(agentId: string): Promise<Agent> {
    return this.createIfAbsent(agentId, async (): Promise<AgentInitConfig> => {
      const runtimeConfig = await this.agentManager.getAgentRuntimeConfig(agentId);
      if (!runtimeConfig) throw new Error('Agent not found');
      return this.buildAgentConfig(runtimeConfig);
    });
  }

  /**
   * 获取或注册 Agent 实例（缓存命中直接返回，否则按 `factory` 构建后注册）。
   *
   * `factory` 只提供 Agent 自身的声明式配置（见 {@link AgentInitConfig}）；
   * 技能与工具统一取环境级注册表，技能再叠加该 Agent 的个人技能目录
   * （`~/vico/agents/{id}/skills`，动态 loader，运行期增删立即可见）；
   * memory/thread/events/checkpointStore 取自注入的全局实例，上下文处理器取
   * `agent.context-processor` 标签扩展。
   *
   * @param agentId - Agent ID
   * @param factory - 未命中缓存时构建 {@link AgentInitConfig} 的回调（通常来自 DB 运行时配置）
   */
  async createIfAbsent(
    agentId: string,
    factory: () => Promise<AgentInitConfig>,
  ): Promise<Agent> {
    const env = this.environment;

    const existing = env.runtime.getAgent(agentId);
    if (existing) return existing;

    const config = await factory();

    // 技能注册表：以环境级 `skills` 为起点派生（共享 loader 状态），再把磁盘上的个人技能目录
    // 作为 dynamic loader 追加到副本上，于是「系统提示词的技能目录」「skill_list / skill_read 工具」
    // 「Agent.skills」共用同一份视图，`~/vico/agents/{id}/skills` 下新增或删除的技能在运行期立即可见。
    const personalSkills = defineSkillLoader(
      () => loadAgentSkills(agentId, { fs: env.filesystem }),
      { dynamic: true },
    );
    const skills = env.skills.clone([personalSkills]);

    // 工具注册表：以环境级 `tools` 为起点克隆一份（共享 loader 状态，不把 Agent 级工具写回环境），
    // 再追加按该 Agent 技能视图构造的 skill 工具。
    //
    // MCP loader 也在这里追加而不是装在环境级：`agent_mcp_servers` 决定每个 Agent 可见的
    // server 子集，环境级单例会把全部 MCP 工具暴露给所有 Agent。`dynamic: true` 让绑定
    // 变更和 server 重连后的工具变化在下一个 turn 就可见，读的是内存快照，开销可忽略。
    const boundServers = env.mcpServers ? await env.mcpServers.serverNamesForAgent(agentId) : undefined;
    const mcpLoaders =
      env.mcp === undefined ? [] : [createMcpToolLoader(env.mcp, { servers: boundServers, dynamic: true })];
    const tools = env.tools.clone(mcpLoaders);
    tools.registerAll(createSkillTools(skills, [], env.filesystem));

    // 上下文处理器：按 `agent.context-processor` 标签注入的扩展（如 fs-tool-selection）
    const processors = env.contextProcessors;

    const agent = await createAgent({
      ...config,
      skills,
      tools,
      processors,
      memory: env.memory,
      thread: env.thread,
      checkpointStore: env.checkpointStore,
      events: env.events,
    });
    env.runtime.register(agent);
    return agent;
  }

  /** 将 DB 运行时配置转换为 AgentInitConfig */
  private async buildAgentConfig(runtimeConfig: AgentRuntimeConfig): Promise<AgentInitConfig> {
    const { agent: a, model, instructions, workspace } = runtimeConfig;

    return {
      id: a.id,
      name: a.name,
      // 取 instructions 而非 a.system_prompt：前者带「空 prompt 给一句默认话」的兜底
      systemPrompt: instructions,
      model: {
        provider: model.provider,
        model: model.model_name,
        baseUrl: model.base_url,
        apiKey: model.api_key,
        // 模型级上下文窗口优先，缺失时回退全局默认（provider v4 不暴露 contextWindow）
        contextWindow: model.context_window ?? this.modelConfig.context_window,
        // 模型级输出上限；缺失时不设上限，交给 provider 默认
        maxOutputTokens: model.max_output_tokens ?? undefined,
      },
      temperature: a.temperature ?? 0.7,
      maxSteps: a.max_steps ?? 10,
      compaction: toCompactionSettings(this.memoryConfig.compaction),
      // 已由 AgentManager 解析为 Agent 个人主页（`~/vico/agents/{id}` 的绝对路径），
      // 不在此再次兜底：会话创建时 LoopAgent 会把它一次性写入 metadata.workspace。
      workspace,
    };
  }
}