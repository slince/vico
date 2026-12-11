/**
 * AgentFactory — 组合 DB 配置查询、Agent 装配与 Vico Runtime 注册。
 *
 * 由容器以依赖注入方式装配（见 services-provider.ts）：agentManager、memory/model
 * 配置切片与容器本身均通过构造注入，不在构建路径上读取全局单例。
 */
import { memorySchema, modelSchema } from '@vico/boot';
import type { z } from 'zod';
import { createAgent, type Agent, type AgentConfig } from '@vico/agent';
import type { ContextProcessor } from '@vico/context';
import type { CompactionSettings } from '@vico/compaction';
import { createSkillTools, defineSkillLoader } from '@vico/skill';
import { loadAgentSkills } from '../agent/agent-skill-loader.js';
import type { AgentManager } from '../services/agent/agent-manager.js';
import type { AgentRuntimeConfig } from '../services/agent/types.js';
import type { ServerContainer } from '../tokens.js';

/** 记忆配置切片（compaction 等） */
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
 * Agent 实例工厂。
 *
 * `create` 按 agentId 查运行时配置、经 {@link createIfAbsent} 装配并复用全局 LRU 缓存。
 *
 * 技能与工具不再按 Agent 绑定装配：`AgentConfig` 不传 `skills` / `tools`，
 * 统一取容器装配的环境级技能集与工具集。
 */
export class AgentFactory {
  constructor(
    private readonly agentManager: AgentManager,
    private readonly memoryConfig: MemoryConfig,
    private readonly modelConfig: ModelConfig,
    private readonly container: ServerContainer,
  ) {}

  /**
   * 获取或注册 Vico Agent 实例（不存在则创建，全局缓存）。
   */
  async create(agentId: string): Promise<Agent> {
    return this.createIfAbsent(agentId, async (): Promise<AgentConfig> => {
      const runtimeConfig = await this.agentManager.getAgentRuntimeConfig(agentId);
      if (!runtimeConfig) throw new Error('Agent not found');
      return this.buildAgentConfig(runtimeConfig);
    });
  }

  /**
   * 获取或注册 Agent 实例（容器缓存命中直接返回，否则按 `factory` 构建后注册）。
   *
   * 技能与工具统一取环境级配置：以容器 `skills` / `tools` 为起点派生，技能再叠加该 Agent
   * 的个人技能目录（`~/vico/agents/{id}/skills`，动态 loader，运行期增删立即可见）。
   * memory/thread/checkpointStore/events 未显式指定时 fallback 到容器装配的全局实例。
   * 上下文处理器额外从容器按 `agent.context-processor` 标签取出（与 config.processors 合并后注入）。
   *
   * @param agentId - Agent ID
   * @param factory - 未命中缓存时构建 AgentConfig 的回调（通常来自 DB 运行时配置）
   */
  async createIfAbsent(agentId: string, factory: () => Promise<AgentConfig>): Promise<Agent> {
    const c = this.container;
    const runtime = c.get('agentRuntime');

    const existing = runtime.getAgent(agentId);
    if (existing) return existing;

    const config = await factory();
    const fs = c.get('filesystem');

    // 技能注册表：以容器 `skills` 为起点派生（共享 loader 状态），再把磁盘上的个人技能目录
    // 作为 dynamic loader 追加到副本上，于是「系统提示词的技能目录」「skill_list / skill_read 工具」
    // 「Agent.skills」共用同一份视图，`~/vico/agents/{id}/skills` 下新增或删除的技能在运行期立即可见。
    const personalSkills = defineSkillLoader(() => loadAgentSkills(agentId, { fs }), { dynamic: true });
    const skills = (await c.resolve('skills')).clone([personalSkills]);

    // 工具注册表：以容器 `tools` 为起点克隆一份（共享 loader 状态，不把 Agent 级工具写回容器），
    // 再追加按该 Agent 技能视图构造的 skill 工具。
    const tools = (await c.resolve('tools')).clone();
    tools.registerAll(createSkillTools(skills, [], fs));

    // 上下文处理器：调用方 config 追加 + 容器按 agent.context-processor 标签注入的扩展（如 fs-tool-selection）
    const processors = [
      ...(config.processors ?? []),
      ...c.getByTag<ContextProcessor>('agent.context-processor'),
    ];

    const agent = await createAgent({
      ...config,
      skills,
      tools,
      processors,
      memory: config.memory ?? c.get('memory'),
      thread: config.thread ?? c.get('thread'),
      checkpointStore: config.checkpointStore ?? c.get('checkpointStore'),
      events: config.events ?? c.get('events'),
    });
    runtime.register(agent);
    return agent;
  }

  /** 将 DB 运行时配置转换为 AgentConfig */
  private async buildAgentConfig(runtimeConfig: AgentRuntimeConfig): Promise<AgentConfig> {
    const { agent: a, model, workspace } = runtimeConfig;

    return {
      id: a.id,
      name: a.name,
      systemPrompt: a.system_prompt,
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
      workspace,
    };
  }
}