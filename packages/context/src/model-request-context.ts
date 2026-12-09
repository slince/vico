// @vico/context - ModelRequestContext: 穿过洋葱层各处理器的可变上下文
import type {AgentMessage, ModelMessage} from '@vico/model';
import {getMessageText, pickPrimaryUserMessage} from '@vico/model';
import type {Tool} from '@vico/tool';
import type {ToolLoader} from '@vico/tool';
import {ToolRegistry} from '@vico/tool';
import {SkillRegistry} from '@vico/skill';
import type {Skill} from '@vico/skill';
import type {Thread, TurnSession, TurnStep} from '@vico/thread';
import {PromptSectionBuilder} from './prompt-section-builder.js';

/** 上下文中的 Agent 引用 — 提供处理器所需的配置字段 */
export interface AgentRef {
  id: string;
  name: string;
  systemPrompt: string;
  temperature: number;
  maxTokens?: number;
  maxSteps: number;
}

/** 穿过洋葱各层的可变上下文 */
export class ModelRequestContext {
  /** Agent 配置（只读引用） */
  readonly agent: AgentRef;
  /** 本轮输入消息组 — 调用方已补齐 id 与 turnId 的输入消息，直接入链 */
  readonly userMessages: AgentMessage[];
  /** 消息列表 — 处理器可追加 history（unshift） */
  messages: AgentMessage[];
  /** 暴露给 LLM 的工具注册表（以工具名为键，处理器可增删改查） */
  tools: ToolRegistry;
  /** 本轮可用的技能注册表（以技能名为键，处理器按需读取；只读，不参与 turn 级增删） */
  readonly skills: SkillRegistry;
  /** 当前 turn 会话（身份 + 线程引用），必传 —— 消息 turnId 的来源 */
  readonly session: TurnSession;
  /** 当前 step（一次 LLM 调用 + 可选工具执行） */
  step?: TurnStep;
  /** 系统提示词 section 构建器 — 处理器通过 registerSection 追加、getSection 调整、render 读取 */
  readonly systemPrompt: PromptSectionBuilder;
  /** 本轮 turn 是否已完结（completed/aborted/failed）；暂停等待审批时为 false，resolve 类后置处理据此跳过 */
  completed = false;

  constructor({
    agent,
    userMessages,
    messages,
    tools,
    toolLoaders,
    skills,
    session,
    step,
  }: {
    agent: AgentRef;
    userMessages?: AgentMessage[];
    messages?: AgentMessage[];
    /** 本轮工具集：既有注册表（引擎按 turn fork 出的视图）或静态工具数组 */
    tools?: Tool[] | ToolRegistry;
    /** 工具加载器（自定义来源）；仅 `tools` 传数组时生效，引擎在洋葱执行前调用 `tools.resolve()` 解析 */
    toolLoaders?: ToolLoader | ToolLoader[];
    /** 本轮技能集：既有注册表（Agent 持有，动态 loader 自行刷新）或静态技能数组 */
    skills?: Skill[] | SkillRegistry;
    session: TurnSession;
    step?: TurnStep;
  }) {
    this.agent = agent;
    this.userMessages = userMessages ?? [];
    this.messages = messages ? [...messages] : [];
    // 调用方已补 id + turnId，直接入链
    this.messages.push(...this.userMessages);
    this.systemPrompt = new PromptSectionBuilder();
    // 已是注册表（含 loader 状态）时直接沿用，避免每轮重建丢失加载结果
    this.tools =
      tools instanceof ToolRegistry
        ? tools
        : new ToolRegistry(tools ?? [], toolLoaders ?? []);
    this.skills =
      skills instanceof SkillRegistry ? skills : new SkillRegistry(skills ?? []);
    this.session = session;
    this.step = step;
  }

  /** 主用户消息（本轮消息组中末条 user 角色；未提供消息组时从 messages 兜底查找） */
  get userMessage(): ModelMessage {
    return pickPrimaryUserMessage(this.userMessages) ?? this.messages.find(m => m.role === 'user')!;
  }

  /** 便捷获取当前线程 */
  get thread(): Thread | undefined {
    return this.session?.thread;
  }

  /**
   * 便捷获取 threadId。
   *
   * @returns 线程 ID，无线程时返回空字符串
   */
  get threadId(): string {
    return this.session?.thread.id ?? '';
  }

  /** 便捷获取工作/语义记忆的用户级作用域标识（单租户内按 userId 隔离） */
  get scopeId(): string {
    return this.session?.thread.userId ?? '';
  }

  /**
   * 获取最后一条用户消息的纯文本内容。
   */
  getLastUserMessage(): string {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const msg = this.messages[i];
      if (msg.role === 'user') return getMessageText(msg);
    }
    return '';
  }
}
