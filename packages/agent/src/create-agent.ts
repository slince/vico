// @vico/agent — 独立 Agent 构建函数，不依赖 Vico 容器
import type {Agent} from './agent.js';
import {LoopAgent} from './loop-agent.js';
import {createDefaultProcessors} from './utils.js';
import {isLanguageModel, type LanguageModel, type ModelConfig, type ModelRef, type ReasoningEffort} from '@vico/model';
import type {TurnEvent} from './types.js';
import type {ApprovalResolver, Tool, ToolLoader} from '@vico/tool';
import {ToolRegistry} from '@vico/tool';
import type {Skill} from '@vico/skill';
import {SkillRegistry} from '@vico/skill';
import {MemoryStore} from '@vico/memory';
import type {ThreadStore} from '@vico/thread';
import type {EventRecorder} from '@vico/events';
import {InMemoryThreadStore} from '@vico/thread';
import {MittEventRecorder} from '@vico/events';
import {ConversationHistoryMemory} from '@vico/memory';
import {composeResolvers, defaultApprovalResolvers} from '@vico/tool';
import type {ContextProcessor} from '@vico/context';
import type {CheckpointStore} from '@vico/checkpoint';
import {MemoryCheckpointStore} from '@vico/checkpoint';
import {ModelContextCompactor} from '@vico/compaction';
import type {CompactionSettings} from '@vico/compaction';


/** LanguageModel 工厂类型 */
export type LanguageModelFactory = (config: ModelConfig) => LanguageModel;

/** 创建 Agent 的输入配置 */
export interface AgentConfig {
  id: string;
  name: string;
  systemPrompt: string;
  model: ModelRef;
  temperature?: number;
  maxSteps?: number;
  /** 推理力度，不传则 provider 默认 */
  reasoning?: ReasoningEffort;
  /**
   * Agent 使用的工具集：可直接传数组（已组装，含内置/文件系统/coding/语义记忆/skill 工具），
   * 也可传已构造好的 {@link ToolRegistry}（自带 loader）。数组形态可用 `toolLoaders` 追加自定义来源。
   */
  tools?: Tool[] | ToolRegistry;
  /** 工具加载器（自定义来源）；仅在 `tools` 传数组时生效，`dynamic: true` 的每个 turn 起始重新解析 */
  toolLoaders?: ToolLoader | ToolLoader[];
  /**
   * Agent 绑定的技能：可直接传数组（已加载），也可传 {@link SkillRegistry}（自带 loader）。
   */
  skills?: Skill[] | SkillRegistry;
  /** 额外追加的上下文处理器（在默认管道之上，如 DI 按 agent.context-processor 标签注入的扩展） */
  processors?: ContextProcessor[];
  memory?: MemoryStore;
  thread?: ThreadStore;
  /** 工作空间路径，作为工具执行的默认工作目录 */
  workspace?: string;
  events?: EventRecorder<TurnEvent>;
  /** 自定义审批 resolver（support/resolve 两段式），插在 never 保护之后、workspace 之前 */
  approvalResolver?: ApprovalResolver;
  checkpointStore?: CheckpointStore;
  /** 上下文压缩配置；未传则不构造 compactor（自动压缩关闭，向后兼容） */
  compaction?: Partial<CompactionSettings>;
}

/**
 * 独立创建 Agent 实例。
 */
export async function createAgent(config: AgentConfig): Promise<Agent> {
  const events = config.events || new MittEventRecorder<TurnEvent>()
  const thread = config.thread || new InMemoryThreadStore()
  const memory = config.memory || new MemoryStore({
    conversation: new ConversationHistoryMemory(thread)
  });

  // 归一化：数组则包一层注册表（工具可附带 loader），已是注册表则沿用其 loader 状态
  const skills =
    config.skills instanceof SkillRegistry
      ? config.skills
      : new SkillRegistry(config.skills ?? []);
  const tools =
    config.tools instanceof ToolRegistry
      ? config.tools
      : new ToolRegistry(config.tools ?? [], config.toolLoaders ?? []);

  // 上下文处理器：默认管道 + 调用方追加的处理器（洋葱层顺序由各自 priority 决定）
  const processors = [
    ...createDefaultProcessors(skills, memory),
    ...(config.processors ?? []),
  ];

  // 上下文压缩器：仅在显式配置 compaction 时构造；模型为 ModelConfig 时才能拿到 contextWindow/摘要模型
  const modelConfig = !isLanguageModel(config.model) ? config.model : undefined;
  // 输出上限来自模型级 maxOutputTokens（AgentConfig 不再暴露独立 maxTokens）
  const maxTokens = modelConfig?.maxOutputTokens;
  const compactor = config.compaction
    ? new ModelContextCompactor({
        thread,
        modelConfig,
        maxTokens,
        settings: config.compaction,
      })
    : undefined;

  // 优先级由各 resolver 的 order() 决定，composeResolvers 内部按 order 升序调度；
  // 自定义 resolver 通过自身 order() 声明插入位置（默认档位见 ApprovalPriority）
  const approvalResolvers: ApprovalResolver[] = [...defaultApprovalResolvers]

  if (config.approvalResolver) {
    approvalResolvers.push(config.approvalResolver)
  }

  return new LoopAgent({
    id: config.id,
    name: config.name,
    systemPrompt: config.systemPrompt,
    model: config.model,
    temperature: config.temperature ?? 0.7,
    reasoning: config.reasoning,
    maxTokens,
    maxSteps: config.maxSteps ?? 10,
    skills,
    tools,
    processors,
    memory: memory,
    thread: thread,
    workspace: config.workspace,
    events: events,
    approvalResolver: composeResolvers(...approvalResolvers),
    checkpointStore: config.checkpointStore || new MemoryCheckpointStore(),
    compactor,
  });
}
