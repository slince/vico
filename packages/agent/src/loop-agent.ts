// @vico/agent - LoopAgent: Agent 默认实现，驱动单个 turn 的 model→tool→repeat 循环
import {randomUUID} from 'node:crypto';
import type {Logger} from 'pino';
import pino from 'pino';

import type {Agent, AgentOptions, CreateThreadOptions} from './agent.js';
import type {AgentMessage, CallModelResult, ModelMessage, ModelRequest, ModelStreamResult, ReasoningEffort} from '@vico/model';
import {
  buildAssistantMessage,
  buildToolResultMessage,
  completedCallIds,
  createLanguageModel,
  ensureToolCallConsistency,
  extractApprovalResponses,
  isLanguageModel,
  ModelClient,
  type ModelRef
} from '@vico/model';
import type {ApprovalDecider, ApprovalMode, Tool, ToolApproval, ToolCall, ToolResult} from '@vico/tool';
import {composeResolvers, defaultApprovalResolvers, ToolExecutor, type ToolExecutionContext} from '@vico/tool';
import type {ToolRegistry} from '@vico/tool';
import type {SkillRegistry} from '@vico/skill';
import type {MemoryStore} from '@vico/memory';
import type {Thread, ThreadMetadata, ThreadStore, TurnSession, TurnStep} from '@vico/thread';
import {fromModelMessage} from '@vico/thread';
import type {EventPayload, EventRecorder, EventType} from '@vico/events';
import type {ChunkType, NoticePayload, UserMessage} from '@vico/stream';
import {
  addUsage,
  createModelStreamTransformer,
  emptyUsage,
  finishPart,
  finishStepPart,
  stampRunId,
  startStepPart,
  toolApprovalRequestPart,
  toolApprovalResponsePart,
  toolOutputDeniedPart,
  toolResultPart
} from '@vico/stream';
import {type CompactionResult, type ContextCompactor, isContextOverflowError} from '@vico/compaction';
import type {Checkpoint, CheckpointApprovalCalls, CheckpointStore, NextAction} from '@vico/checkpoint';
import {createAggregatedAbortController, Pipeline, StreamWriter} from '@vico/utils';
import type {ContextProcessor} from '@vico/context';
import {ModelRequestContext} from '@vico/context';
import type {
  ModelStepResult,
  ResolvedApprovals,
  RunOptions,
  StepLoopResult,
  TurnContext,
  TurnResult,
} from './loop-agent-options.js';
import {createDefaultProcessors, normalizeUserMessage} from './utils.js';
import {TurnOutput} from './turn-output.js';
import type {TurnEvent} from './types.js';

/** LoopAgent 构造选项 */
export interface LoopAgentOptions extends AgentOptions {
  /** 上下文处理器，不传则使用默认管道 */
  processors?: ContextProcessor[];
}

/** LoopAgent — Agent 默认实现，编排 model→tool→repeat 循环 */
export class LoopAgent
  implements Agent {

  readonly id: string;
  readonly name: string;
  readonly systemPrompt: string;
  readonly modelClient: ModelClient;
  /** 原始模型引用（LanguageModel 实例或 ModelConfig 配置），run 级仅切换模型名时复用 */
  readonly model: ModelRef;
  readonly temperature: number;
  readonly reasoning?: ReasoningEffort;
  readonly maxTokens?: number;
  readonly maxSteps: number;
  readonly skills: SkillRegistry;
  readonly tools: ToolRegistry;
  readonly memory: MemoryStore;
  readonly thread: ThreadStore;
  readonly approvalResolver: ApprovalDecider;
  readonly events: EventRecorder<TurnEvent>;
  readonly workspace?: string;
  readonly compactor?: ContextCompactor;
  readonly checkpointStore: CheckpointStore;
  readonly logger: Logger;

  private readonly toolExecutor: ToolExecutor;
  private readonly contextProcessors: Pipeline<ModelRequestContext>;
  /** run 级覆盖模型客户端（key 为模型名），复用已构建实例，避免重复 createLanguageModel/new */
  private readonly modelOverrides = new Map<string, ModelClient>();

  constructor(options: LoopAgentOptions) {
    this.id = options.id;
    this.name = options.name;
    this.systemPrompt = options.systemPrompt;
    this.model = options.model;

    // 构建大语言模型
    const languageModel = isLanguageModel(options.model) ? options.model : createLanguageModel(options.model)
    this.modelClient = new ModelClient(languageModel);

    this.temperature = options.temperature;
    this.reasoning = options.reasoning;
    this.maxTokens = options.maxTokens;
    this.maxSteps = options.maxSteps;
    this.skills = options.skills;
    this.tools = options.tools;
    this.memory = options.memory;
    this.thread = options.thread;
    this.approvalResolver = options.approvalResolver ?? composeResolvers(...defaultApprovalResolvers);
    this.events = options.events;
    this.workspace = options.workspace;
    this.compactor = options.compactor;
    this.checkpointStore = options.checkpointStore;
    this.logger = options.logger ?? pino();

    // 执行侧按本轮快照查找（见 templateTools / executeToolCalls 传参），此处静态表仅作兜底
    this.toolExecutor = new ToolExecutor({ tools: options.tools.list() });

    const processors = options.processors ?? createDefaultProcessors(options.skills, options.memory)
    this.contextProcessors = new Pipeline<ModelRequestContext>().use(...processors);
  }

  get log(): Logger {
    return this.logger;
  }

  /**
   * 订阅 turn 事件，委托给事件系统。
   *
   * @param event - 事件类型名称
   * @param handler - 事件处理函数
   */
  on<K extends EventType<TurnEvent>>(event: K, handler: (data: EventPayload<TurnEvent, K>) => void): void {
    this.events.on(event, handler);
  }

  /**
   * 取消订阅 turn 事件。
   *
   * @param event - 事件类型名称
   * @param handler - 要移除的事件处理函数
   */
  off<K extends EventType<TurnEvent>>(event: K, handler: (data: EventPayload<TurnEvent, K>) => void): void {
    this.events.off(event, handler);
  }

  /**
   * 创建新会话（Thread）。
   *
   * @param options - 会话配置（标题、用户、工作区、元数据）
   * @returns 新创建的 Thread
   */
  async createThread(options: CreateThreadOptions = {}): Promise<Thread> {
    const id = `${this.id}-${randomUUID()}`;
    // 唯一允许兜底的位置：创建会话时用 agent 级 workspace 作为默认值，并一次性落库到 metadata。
    // 之后运行时（turn 起始、服务端 getThreadWorkspace）只认 metadata.workspace，不再二次兜底。
    const workspace = options.workspace ?? this.workspace;
    const metadata: ThreadMetadata = { ...options.metadata };
    if (workspace) metadata.workspace = workspace;
    else delete metadata.workspace;
    const thread = await this.thread.createThread(this.id, options.title ?? 'New thread', id, {
      userId: options.userId,
      metadata,
    });
    this.log.debug({ threadId: id, agentId: this.id }, 'thread created');
    return thread;
  }

  /**
   * 发起一次对话：发送消息并等待返回最终结果（非流式）。
   *
   * @param message - 用户消息
   * @param options - 调用参数
   * @returns turn 最终结果
   */
  async invoke(message: UserMessage, options: RunOptions): Promise<TurnResult> {
    const output = this.run(await normalizeUserMessage(message), options);
    return output.result();
  }

  /**
   * 流式对话 — 返回 TurnOutput，含 ReadableStream 流和 result() 方法。
   *
   * @param message - 用户消息
   * @param options - turn 运行参数
   */
  async stream(message: UserMessage, options: RunOptions): Promise<TurnOutput> {
    return this.run(await normalizeUserMessage(message), options);
  }

  /**
   * 执行一个 turn，同步返回 TurnOutput（含 ReadableStream 流和 result() 方法）。
   * 历史消息由 Memory 自动补充。外部通过 TurnOutput.abort() 终止。
   *
   * @param userMessages - 本轮输入消息组
   * @param options - turn 运行参数
   * @returns TurnOutput 实例，包含输出流和 result() 方法
   */
  private run(userMessages: ModelMessage[], options: RunOptions): TurnOutput {
    const { promise, resolve } = Promise.withResolvers<TurnResult>();

    // 统一中断源：TurnOutput.abort() / 流 cancel 直接取消它，外部 signal 经聚合联动到同一 ac
    const abortController = createAggregatedAbortController(options.signal);

    // runId：本次 stream() 调用的标识，盖章到每条 chunk（优先采用调用方传入的 runId，缺省时生成；暂停恢复走新 run）
    const runId = options.runId ?? randomUUID();

    const stream = new ReadableStream<ChunkType>({
      start: async (controller) => {
        // 输出写入器：封装 controller，供 TurnContext.output 使用
        const output = new StreamWriter(controller);
        try {
          const result = await this.start({
            userMessages,
            signal: abortController.signal,
            output,
            runId,
            thread: options.thread,
            reasoning: options.reasoning,
            modelClient: this.resolveModelClient(options.model),
            // 透传给各 resolver 的审批政策模式（由默认链中的 approvalModeResolver 处理）
            approvalMode: options.approvalMode,
          });
          resolve(result);
        } catch (err) {
          const error = err instanceof Error ? err : String(err);
          // 向流内透出错误 part（controller 可能已关闭，静默兜底）
          try { output.write(stampRunId(runId, { type: 'error', payload: { error } })); } catch { /* already closed */ }
          // 始终 resolve：错误已通过流透出，消费者无需 try-catch
          resolve({ status: 'failed', steps: 0, usage: emptyUsage(), messages: [], error });
        } finally {
          try { controller.close(); } catch { /* already closed */ }
        }
      },
      cancel() {
        abortController.abort();
      },
    });

    return new TurnOutput(stream, promise, abortController);
  }

  /**
   * 解析本次 run 使用的 ModelClient。
   *
   * 仅切换模型名，provider/apiKey/baseUrl 复用 agent 原始 ModelConfig；
   * 未传模型名时回退默认 modelClient。
   * agent 由 LanguageModel 实例构建时无法重建模型：切换到自身 modelId 视为不切换，
   * 切换到其它模型名则直接报错。
   *
   * @param modelName - run 级模型名（可选）
   * @returns 本次 run 使用的模型客户端
   */
  private resolveModelClient(modelName?: string): ModelClient {
    if (!modelName) {
      return this.modelClient;
    }
    if (isLanguageModel(this.model)) {
      if (modelName !== this.model.modelId) {
        throw new Error(`Cannot switch to model "${modelName}": this agent was built from a LanguageModel instance and only supports its own model "${this.model.modelId}"`);
      }
      return this.modelClient;
    }

    const cached = this.modelOverrides.get(modelName);
    if (cached) {
      return cached;
    }
    const model = createLanguageModel({ ...this.model, model: modelName });
    const modelClient = new ModelClient(model);
    this.modelOverrides.set(modelName, modelClient);
    return modelClient;
  }

  /**
   * runTurn 的核心逻辑，由 ReadableStream 的 start 回调调用。
   * 自动检测 thread 中是否存在 paused turn，有则恢复执行，无则创建新 turn。
   */
  private async start(ctx: {
    userMessages: ModelMessage[];
    signal: AbortSignal;
    output: StreamWriter<ChunkType>;
    runId: string;
    thread: Thread;
    reasoning?: ReasoningEffort;
    modelClient: ModelClient;
    approvalMode?: ApprovalMode;
  }): Promise<TurnResult> {
    const { userMessages, signal, output, runId, thread, reasoning, modelClient, approvalMode } = ctx;

    // 仅使用会话绑定的工作区；未绑定时为空，工具层按「绝对路径优先 / 进程 cwd」降级
    const workspace = thread.metadata?.workspace as string | undefined;

    // 自动恢复所有未完成的 turn（paused/running/failed），前提是存在 checkpoint。
    // 整体包进 per-turn 锁，并在锁内重读最新版本，规避并发恢复 TOCTOU。
    const latestTurn = await this.thread.getLatestTurn(thread.id);
    let turn;
    let checkpoint;
    if (latestTurn && latestTurn.status !== 'completed') {
      turn = latestTurn;
      checkpoint = await this.checkpointStore.getLatest(latestTurn.id)
    } else {
      turn = await this.thread.createTurn(thread.id);
    }

    if (!checkpoint) {
      // turn 开始时显式创建 checkpoint 初始版本（version=1），后续子步骤以 append 追加版本
       checkpoint = await this.checkpointStore.create(turn.id, thread.id);
    }

    const session: TurnSession = { workspace, thread, turn };
    return this.startTurn({ session, userMessages, signal, output, runId, checkpoint, reasoning, modelClient, approvalMode });
  }

  /** 创建新的 turn 并开始执行 */
  private async startTurn(params: {
    session: TurnSession;
    userMessages: ModelMessage[];
    signal: AbortSignal;
    output: StreamWriter<ChunkType>;
    runId: string;
    checkpoint: Checkpoint;
    reasoning?: ReasoningEffort;
    modelClient: ModelClient;
    approvalMode?: ApprovalMode;
  }): Promise<TurnResult> {
    const { session, userMessages, signal, output, runId, checkpoint, reasoning, modelClient, approvalMode } = params;

    this.emit({ type: 'turn.start', thread: session.thread, turn: session.turn });
    output.write(stampRunId(runId, { type: 'start', payload: { turnId: session.turn.id } }));

    const {decisions} = extractApprovalResponses(userMessages)

    // 本轮输入消息补 id + turnId：id 前端已带则沿用、缺失由引擎生成；
    // turnId 统一归属本轮 turn，保证「内存消息链 → 落库 → 历史接口」一致
    const converted: AgentMessage[] = userMessages.map((m) => ({
      ...m,
      id: (m as { id?: string }).id ?? randomUUID(),
      turnId: session.turn.id,
    }));

    // 每轮派生视图：基础集与 loader 状态共享（静态 loader 只跑一次，动态每轮刷新），
    // 视图独立 —— 处理器在本轮的 add/delete 不会跨越 turn 泄漏到下一轮。
    const turnTools = this.tools.fork();

    const requestContext = new ModelRequestContext({
      agent: this,
      userMessages: converted,
      tools: turnTools,
      session,
    });

    // 工具加载器解析：在洋葱执行前完成，保证本 turn 内「模型可见工具 / 审批判定 / 执行查找」同源同快照。
    // 单个 loader 失败不影响其它来源。
    await turnTools.resolve();

    // 洋葱执行：各处理器前置注入（enter 段）→ 核心（构建 TurnContext + runLoop）→ 逆序后置（resolve 段）。
    // 核心产物经闭包传出；resolve 段跑完后统一交给 finalizeTurn 收尾（落库 + 流终结）。
    let context: TurnContext;
    let loopResult: StepLoopResult;
    await this.contextProcessors.execute(requestContext, async () => {
      // 本轮次的上下文对象：洋葱产出的 systemPrompt / tools 物化为快照，可变上下文不再透传
      context = {
        systemPrompt: requestContext.systemPrompt.render(),
        tools: requestContext.tools.list(),
        messages: [...requestContext.messages],
        decisions: decisions,
        approvedTools: new Map<string, ToolApproval>(),
        session,
        signal,
        output,
        runId,
        checkpoint,
        // 当前 step 序号，从 checkpoint.nextStepIndex 读回恢复点 N；saveCheckpoint 据此取值
        stepIndex: checkpoint.nextStepIndex,
        // 从 checkpoint.usage 读回累计用量（崩溃恢复不丢量；usage 为必选字段，createCheckpoint 已初始化空用量）
        usage: checkpoint.usage,
        reasoning,
        modelClient,
        approvalMode,
      };

      // 从 session 加载会话配置
      this.loadSessionApprovals(session, context);

      // 保存本轮会话消息
      await this.persistMessages(context, converted);

      // 历史压力压缩
      await this.compactForPressure(context);

      loopResult = await this.runLoop(context);

      // 非暂停（完结/失败/中止）时标记完结，resolve 类后置处理据此执行；暂停等待审批则不落情景记忆
      if (loopResult.status !== 'paused') {
        requestContext.completed = true;
      }
    });

    return this.finalizeTurn(context!, loopResult!);
  }

  /**
   * loop 结束后的收尾：按结果状态落库、终结输出流并返回最终 TurnResult。
   *
   * 注意：resolve 类后置处理（如情景记忆落库）已由洋葱 unwind 在 execute 中跑完，
   * 本方法只负责「落库 + 流终结」，保证 finish part 是流内最后一个事件。
   */
  private async finalizeTurn(context: TurnContext, result: StepLoopResult): Promise<TurnResult> {

    const {session: {thread, turn}} = context
    // result.usage 已是 runLoop 里累进 context.usage 后的累计值，直接取用，避免与历史用量重复累加
    const usage = result.usage;

    // 暂停时不 finalize trace session，保留会话供恢复时复用
    if (result.status === 'paused') {
      this.log.info({ turnId: turn.id, steps: result.steps }, 'turn paused');
      // 暂停也关闭本次输出流，发终态 finish part（恢复执行走新的 run/流）
      context.output.write(stampRunId(context.runId, finishPart('stop', usage)));
      this.emit({ type: 'turn.end', thread, turn });
      return {
        status: 'paused',
        steps: result.steps,
        usage,
        messages: context.messages,
        thread,
        turn,
      };
    }

    // 模型错误导致的失败
    if (result.status === 'failed') {
      // 失败态也落库本 turn 累计用量，供审计与 thread 累加
      await this.thread.updateTurn(turn.id, {
        status: 'failed',
        steps: result.steps,
        metadata: { ...turn.metadata, usage },
      });
      await this.saveCheckpoint(context, 'failed')

      context.output.write(stampRunId(context.runId, finishPart('error', usage)));
      this.emit({ type: 'turn.end', thread, turn });

      return {
        status: 'failed',
        steps: result.steps,
        usage,
        messages: context.messages,
        thread,
        turn,
        error: result.error,
      };
    }

    // 更新turn的完结态，并把本 turn 累计用量写入 turn.metadata.usage
    await this.thread.updateTurn(turn.id, {
      status: result.status,
      steps: result.steps,
      metadata: { ...turn.metadata, usage },
    });

    // turn 完结后累加 thread 总用量（含分叉产生的调用，实际消费口径）
    const threadUsage = addUsage(thread.metadata?.usage ?? emptyUsage(), usage);
    await this.thread.updateThread(thread.id, { metadata: { ...thread.metadata, usage: threadUsage } });

    // 终态进版本链（nextAction='end'），审计可见；版本链全量保留
    await this.saveCheckpoint(context, 'end')

    // 终态生命周期 part：中断先发 abort，再统一发 finish
    if (result.status === 'aborted') {
      context.output.write(stampRunId(context.runId, { type: 'abort', payload: {} }));
    }
    context.output.write(stampRunId(context.runId, finishPart(result.status === 'aborted' ? 'other' : 'stop', usage)));
    this.emit({ type: 'turn.end', thread, turn });

    return {
      status: result.status,
      steps: result.steps,
      usage,
      messages: context.messages,
      thread,
      turn,
    };
  }

  /**
   * 执行 step loop，由 startTurn 的洋葱核心调用（新 turn 与恢复共用）。
   */
  private async runLoop(context: TurnContext): Promise<StepLoopResult> {
    const {session: {turn}, signal} = context

    // 恢复现场 + 解析出待执行工具清单（不执行）；null 表示无待执行（初始 turn / 已完结）
    let resume = await this.loadCheckpoint(context)

    // stepIndex 已在 startTurn 从 checkpoint 读回恢复点 N；loadCheckpoint 不再推进它
    while (context.stepIndex < this.maxSteps && !signal.aborted) {
      const step: TurnStep = { index: context.stepIndex, messages: context.messages };

      // step 开始边界（前端 STEP_STARTED）：每个迭代都发，含恢复补跑工具的阶段
      context.output.write(stampRunId(context.runId, startStepPart(context.stepIndex)));

      // 恢复续跑的首个迭代：LLM 已在上轮完成，跳过 executeModelStep，直接消费恢复清单
      const r: ModelStepResult = resume
        ? { action: 'continue', resolved: resume, usage: emptyUsage() }
        : await this.executeModelStep(step, context);
      // 恢复清单只消费一次（非恢复路径 resume 本就是 null，赋 null 无副作用）
      resume = null;

      // 累计用量直接累进 context.usage，随 saveCheckpoint 落版本、随 finalize 落库
      context.usage = addUsage(context.usage, r.usage);

      if (r.action === 'pause') {
        // 暂停：先闭合本 step（前端 STEP_FINISHED，reason=pause），再落现场与状态
        context.output.write(stampRunId(context.runId, finishStepPart(context.stepIndex, 'pause', r.usage)));

        // 暂停现场进版本树（nextAction='tool-approval'）
        const resolved = r.resolved!;
        await this.saveCheckpoint(context, 'tool-approval', {
          pendingApprovalCalls: resolved.pendingApprovalCalls,
          approvedCalls: resolved.approvedCalls,
          deniedResults: resolved.deniedResults,
        })
        // 暂停前写 usage 快照：context.usage 已是累计值（历史 + 本次 loop）
        await this.thread.updateTurn(turn.id, {
          status: 'paused',
          steps: context.stepIndex,
          metadata: { ...turn.metadata, usage: context.usage },
        });
        return { status: 'paused', steps: context.stepIndex, usage: context.usage };
      }

      // 模型错误导致的 break：先闭合本 step（前端 STEP_FINISHED，reason=error），再短路
      if (r.action === 'break' && r.error) {
        context.output.write(stampRunId(context.runId, finishStepPart(context.stepIndex, 'error', r.usage)));
        return { status: 'failed', steps: context.stepIndex, usage: context.usage, error: r.error };
      }

      // 走到这里只有两种成功情形：break（终态，无工具）或 continue（有工具待执行）。
      // 仅 continue 需要执行工具，结果一并落消息链（checkpoint 已留执行清单）。
      if (r.action === 'continue') {
        const resolved = r.resolved!;
        await this.executeToolCalls(context, resolved.approvedCalls, resolved.deniedResults);
      }

      // step 结束边界（前端 STEP_FINISHED）：工具执行完（continue）或终态答案（break）后发，reason=end
      context.output.write(stampRunId(context.runId, finishStepPart(context.stepIndex, 'end', r.usage)));

      if (r.action === 'break') {
        break
      }
      // step 完成 → 推进版本：清单清空，标志本轮决策执行完毕
      context.stepIndex++;
    }
    return { status: signal.aborted ? 'aborted' : 'completed', steps: context.stepIndex, usage: context.usage };
  }

  /**
   * 保存checkpoint
   * @param context
   * @param nextAction
   * @param partial
   * @private
   */
  private async saveCheckpoint(context: TurnContext, nextAction: NextAction, partial?: CheckpointApprovalCalls): Promise<Checkpoint> {

    const {checkpoint} = context

    // nextStepIndex 语义：下一个要执行的 model step 序号。'model' 边界当前步已完成，故 = context.stepIndex + 1；其余阶段 = context.stepIndex
    const nextStepIndex = nextAction === 'model' ? context.stepIndex + 1 : context.stepIndex;

    // tool call 已经调用完结，不需要继承
    const withoutToolCall = nextAction === 'model' || nextAction === 'end' || nextAction === 'failed';

    const pendingApprovalCalls = withoutToolCall ? [] : (partial?.pendingApprovalCalls ?? checkpoint.pendingApprovalCalls);
    const approvedCalls = withoutToolCall ? [] : (partial?.approvedCalls ?? checkpoint.approvedCalls);
    const deniedResults = withoutToolCall ? [] : (partial?.deniedResults ?? checkpoint.deniedResults);

    return context.checkpoint = await this.checkpointStore.append(context.checkpoint, {
      parentId: checkpoint.id,
      nextStepIndex: nextStepIndex,
      nextAction: nextAction,
      decisions: Array.from(context.decisions.values()),
      approvedTools: Array.from(context.approvedTools.values()),
      pendingApprovalCalls: pendingApprovalCalls,
      approvedCalls: approvedCalls,
      deniedResults: deniedResults,
      lastMessageId: checkpoint.lastMessageId,
      // 累计用量随版本落库，恢复现场时据此续算（崩溃恢复不丢量）
      usage: context.usage,
    });
  }

  /**
   * 从 checkpoint 中还原现场
   * @param context
   * @private
   */
  private async loadCheckpoint(context: TurnContext): Promise<ResolvedApprovals | null> {
    const {checkpoint} = context

    // 已完结的忽略
    if (checkpoint.nextAction === 'end') {
      return null
    }

    // 还原到上下文
    checkpoint.decisions.forEach(decision => {context.decisions.set(decision.toolCallId, decision)})
    checkpoint.approvedTools.forEach(tool => {context.approvedTools.set(tool.toolName, tool)})

    // 已完成的 tool call ids
    const completedToolCallIds = completedCallIds(context.messages)

    const approvedCalls: ToolCall[] = [];
    const deniedResults: ToolResult[] = [];
    // session 级审批工具名（循环内收集，循环结束后批量持久化）
    const sessionScopedTools = new Set<string>();

    // 待审批的call
    for (const pendingCall of checkpoint.pendingApprovalCalls) {
      const decision = context.decisions.get(pendingCall.id)
      const approvedTool = context.approvedTools.get(pendingCall.name);

      if (!decision && !approvedTool) {
        continue
      }

      // 有显式决策时以决策为准；否则说明工具已被自动放行（approvedTools 恒为 approved: true）
      const approved = decision?.approved ?? approvedTool?.approved ?? false;
      const scope = decision?.scope ?? 'turn';
      const reason = decision?.reason;
      // 回放审批决策到输出流（恢复后的新流可见完整审批链路），reason 携带用户文本回答
      context.output.write(stampRunId(context.runId, toolApprovalResponsePart(pendingCall, approved, { scope, reason })));
      if (approved) {
        // 批准后正常执行 execute（澄清类工具从 ctx.approval 读取用户回答）
        approvedCalls.push(pendingCall);
        // 追踪到 approvedTools，确保同一 turn 后续 step 中该工具自动放行
        context.approvedTools.set(pendingCall.name, {
          toolName: pendingCall.name,
          approved: true,
          approvedAt: Date.now(),
        });
        // session 级审批：收集工具名，循环结束后批量持久化到 thread.metadata
        if (scope === 'session') {
          sessionScopedTools.add(pendingCall.name);
        }
      } else {
        context.output.write(stampRunId(context.runId, toolOutputDeniedPart(pendingCall)));
        deniedResults.push({
          callId: pendingCall.id, name: pendingCall.name,
          status: 'error', output: null,
          error: 'Rejected by user',
        });
      }
    }
    // session 级审批批量落库：一次 updateThread，避免逐个写入
    await this.saveSessionApprovals(context, sessionScopedTools);

    // 待执行的 tool calls：checkpoint 已批准的 + 本轮解析批准的，差集掉已完成的（防崩溃残留重复执行）
    const allApprovedCalls = [...checkpoint.approvedCalls, ...approvedCalls].filter(call => !completedToolCallIds.has(call.id))
    const allDeniedResults = [...checkpoint.deniedResults, ...deniedResults].filter(result => !completedToolCallIds.has(result.callId))

    // 交由 runLoop 循环统一执行（复用 executeToolCalls → finish-step → stepIndex++ 路径）
    if (allApprovedCalls.length === 0 && allDeniedResults.length === 0) {
      return null
    }
    return { approvedCalls: allApprovedCalls, deniedResults: allDeniedResults, pendingApprovalCalls: [] };
  }

  /**
   * 执行工具调用
   * @param context
   * @param approvedCalls
   * @param deniedResults
   * @private
   */
  private async executeToolCalls(context: TurnContext, approvedCalls: ToolCall[], deniedResults: ToolResult[]){
    // 预先保存checkpoint
    if (approvedCalls.length  === 0 && deniedResults.length === 0) {
      return
    }

    await this.saveCheckpoint(context, 'tool-execution', {
      pendingApprovalCalls: [],
      approvedCalls: approvedCalls,
      deniedResults: deniedResults,
    })

    // 工具执行上下文：直接注入线程存储端口，供需要持久化 turn 状态的工具（如 todo_write）显式落库
    const execContext: ToolExecutionContext = {
      session: context.session,
      signal: context.signal,
      decisions: context.decisions,
      threadStore: this.thread,
    };

    // 执行本轮批准的调用；拒绝结果一并落消息链
    // 传入本 turn 工具快照，使 loader 动态来源的工具也能被执行（与模型可见/审批判定同源）
    const toolResults = await this.toolExecutor.executeToolCalls(approvedCalls, execContext, (call, result) => {
      context.output.write(stampRunId(context.runId, toolResultPart(result, call.args)));
    }, context.tools);
    await this.appendToolResults([...toolResults, ...deniedResults], context);

    await this.saveCheckpoint(context, 'model')
  }


  /**
   * 执行一个 model step 的模型侧流程：压缩 → model 调用 → 审批分类。
   *
   * 职责边界：本方法只负责「生成 + 分类」，不直接执行工具。工具执行与结果持久化
   * 由 runLoop 在 append「计划版本」后进行（每 step 双写：计划 + 推进），以便工具
   * 执行中途中断/崩溃时可按「checkpoint 清单 − 消息链已完成」差集恢复补跑。
   *
   * @param step 当前步骤对象（携带 index 与消息链）
   * @param context 本 turn 的共享上下文（消息、审批状态、中断信号、流控制器、checkpoint）
   * @returns 步骤结果，action 三态：
   *   - `break`：token 耗尽 / 模型出错 / 已中止 / 无工具调用，终止循环
   *   - `pause`：存在待审批工具，暂停 turn 等待客户端审批（附 resolved.pendingApprovalCalls）
   *   - `continue`：工具已审批通过，交由 runLoop 落「计划版本」后执行
   */
  private async executeModelStep(step: TurnStep, context: TurnContext): Promise<ModelStepResult> {

    let usage = emptyUsage();

    const modelResult = await this.callModel(step, context);

    // 已中止优先于模型错误：取消导致的 AbortError 不是失败，走 break 让 runLoop 落到 aborted
    if (context.signal.aborted) {
      return { action: 'break', usage };
    }

    // 如果模型调用出错，提前结束
    if (modelResult.error) {
      return { action: 'break', usage, error: modelResult.error };
    }

    usage = addUsage(usage, modelResult.usage);

    // 审批分类（不执行工具，执行由 runLoop 统一调度）
    const resolved = await this.resolveToolApprovals(modelResult.toolCalls, context);

    // 模型输出后的消息处理（text + tool-call parts 组装为原生 assistant 消息）
    if (modelResult.text || modelResult.toolCalls.length > 0) {
      const assistantMsg = buildAssistantMessage(modelResult.text, modelResult.toolCalls, modelResult.reasoning, resolved.pendingApprovalCalls);
      // id 在产生时确定，内存消息链与持久化副本共用，保证流式/历史/前端是同一标识
      const messageId = randomUUID();
      context.messages.push({ ...assistantMsg, id: messageId, turnId: context.session.turn.id });
      // usage 与 assistant 消息一一对应：仅在持久化副本上挂载，消息链保持纯净（不随上下文发给模型）
      await this.persistMessages(context, [{ ...assistantMsg, id: messageId, usage: modelResult.usage }]);
    }

    if (modelResult.toolCalls.length === 0) {
      return { action: 'break', usage };
    }

    // 有待审批的工具 → 暂停 turn
    // 因为未决的 tool_use 不能出现在发给模型的后续请求中
    if (resolved.pendingApprovalCalls.length > 0) {
      return { action: 'pause', resolved, usage };
    }

    // 已批准的调用不再在此执行——审批分类结果返回 runLoop：先落「计划版本」清单再执行，
    // 使工具执行中途中断/崩溃时可按「checkpoint 清单 − 消息链已完成」差集恢复补跑。
    return { action: 'continue', resolved, usage };
  }

  /**
   * 解析工具审批：遍历 toolCalls，按策略分类为 approvedCalls / deniedResults / pendingApprovalCalls。
   */
  private async resolveToolApprovals(toolCalls: ToolCall[], context: TurnContext): Promise<ResolvedApprovals> {
    const approvedCalls: ToolCall[] = [];
    const deniedResults: ToolResult[] = [];
    const pendingApprovalCalls: ToolCall[] = [];

    for (const call of toolCalls) {
      // 审批判定用本 turn 的工具快照（含 loader 动态来源），与模型可见工具保持一致
      const tool = this.toolExecutor.findTool(call.name, context.tools);
      const policy = tool?.policy ?? 'auto';

      // 工具未注册 → 直接拒绝
      if (!tool) {
        deniedResults.push({
          callId: call.id, name: call.name,
          status: 'error', output: null,
          error: `Tool "${call.name}" 未找到`,
        });
        context.output.write(stampRunId(context.runId, toolOutputDeniedPart(call)));
        continue;
      }

      // session 级放行：本 thread 内已「始终允许」的工具跳过 resolver 直接批准
      // （loadSessionApprovals 在 turn 起始已把 thread.metadata.approvedTools 预填进来）
      if (context.approvedTools.get(call.name)?.approved === true) {
        approvedCalls.push(call);
        continue;
      }

      const decision = await this.approvalResolver(call, tool, policy, {
        toolArgs: call.args,
        workspace: context.session.workspace,
        approvalMode: context.approvalMode,
      });

      switch (decision.status) {
        case 'approved': {
          context.approvedTools.set(call.name, {
            toolName: call.name,
            approved: true,
            approvedAt: Date.now(),
          });
          approvedCalls.push(call);
          break;
        }
        case 'paused': {
          context.output.write(stampRunId(context.runId, toolApprovalRequestPart(call)));
          pendingApprovalCalls.push(call);
          break;
        }
        case 'denied': {
          deniedResults.push({
            callId: call.id, name: call.name,
            status: 'error', output: null,
            error: decision.reason ?? 'Blocked by policy',
          });
          context.output.write(stampRunId(context.runId, toolOutputDeniedPart(call)));
          break;
        }
      }
    }

    return { approvedCalls, deniedResults, pendingApprovalCalls };
  }

  /**
   * 批量持久化 session 级工具审批到 thread.metadata。
   */
  private async saveSessionApprovals(context: TurnContext, toolNames: Set<string>): Promise<void> {
    if (toolNames.size === 0) return;

    const meta = context.session.thread.metadata ?? {};
    meta.approvedTools ??= {};
    const now = Date.now();
    for (const toolName of toolNames) {
      meta.approvedTools[toolName] = { approvedAt: now };
    }

    await this.thread.updateThread(context.session.thread.id, { metadata: meta });
  }

  /**
   * 从 thread.metadata 加载 session 级审批，预填入 approvedTools Map。
   */
  private loadSessionApprovals(session: TurnSession, context: TurnContext): void {
    const sessionApproved = session.thread.metadata?.approvedTools;
    if (!sessionApproved) return;
    for (const [name, entry] of Object.entries(sessionApproved)) {
      context.approvedTools.set(name, {
        toolName: name,
        approved: true,
        approvedAt: entry.approvedAt });
    }
  }

  /**
   * 批量持久化消息到 threadStore。
   */
  async persistMessages(context: TurnContext, messages: AgentMessage[]): Promise<void> {
    if (messages.length === 0) {
      return
    }

    const threadId = context.session.thread.id;
    const turnId = context.session.turn.id;

    // usage 与消息一一对应：fromModelMessage 从每条消息取出 usage 写入 metadata；
    // id 透传给存储，落库沿用引擎生成的标识
    const converted = messages.map(message => ({ threadId, turnId, id: message.id, ...fromModelMessage(message) }))
    const created = await this.thread.appendEntries(converted);

    // 记录最后一条消息 id，供 fork 时截断消息链精确定位
    const last = created.at(-1);
    if (last) {
      context.checkpoint.lastMessageId = last.id;
    }
  }

  /**
   * 发射事件到订阅者（箭头函数绑定 this，可直接作为回调传递）。
   */
  emit = (event: TurnEvent): void => {
    this.events.emit(event);
  };

  /** 工具结果 → 原生 tool 消息 + 批量持久化 */
  async appendToolResults(toolResults: ToolResult[], context: TurnContext): Promise<void> {
    if (toolResults.length === 0) {
      return
    }
    const messages: (ModelMessage & { id: string })[] = [];

    for (const r of toolResults) {
      const message = buildToolResultMessage(r);
      // 与 assistant 消息同理：id 产生即定，内存消息链与持久化共用
      const messageId = randomUUID();
      context.messages.push({ ...message, id: messageId, turnId: context.session.turn.id });
      messages.push({ ...message, id: messageId });
    }

    await this.persistMessages(context, messages);
  }

  /**
   * 推送一条系统通知（`data-notice` 帧）。
   *
   * 走 `data-*` 通用通道、`transient` 只推流不落库：通知属于执行过程信息，
   * 既不该进 assistant 消息内容，也不该落进会话历史（否则会被模型上下文读到）。
   * 写入失败（controller 已关闭）时静默忽略，不影响 turn。
   *
   * @param context - 当前 turn 上下文
   * @param notice - 通知载荷
   */
  private emitNotice(context: TurnContext, notice: NoticePayload): void {
    try {
      context.output.write({ type: 'data-notice', data: notice, transient: true });
    } catch {
      // 流已关闭（客户端断开 / turn 已收尾）：通知丢弃即可
    }
  }

  /**
   * 历史压力压缩，在持久化本轮用户消息之后、进入 step loop 之前调用。
   * 直接复用 TurnContext（已注入历史 + session.turn），不再自行查询历史。
   *
   * 「正在压缩上下文…」通知由 compactor 的 onStart 回调触发，只在
   * auto 开启、越过阈值且存在可归档区间时才会真正发出；未配置 compactor 或
   * contextWindow 缺失时跳过（只记 warn 日志），不阻塞 turn。
   */
  private async compactForPressure(context: TurnContext): Promise<void> {
    if (!this.compactor) return;
    const noticeId = randomUUID();
    // 仅在确实要压缩时才发开始通知（auto 关闭 / 未越阈值 / 无可归档区间时不打扰用户）
    let started = false;
    try {
      const result = await this.compactor.compactIfNeeded(context, 'pressure', {
        onStart: () => {
          started = true;
          this.emitNotice(context, {
            id: noticeId,
            kind: 'context-compaction',
            level: 'info',
            phase: 'start',
            title: '正在压缩上下文…',
          });
        },
      });
      if (result) {
        this.emitNotice(context, {
          id: noticeId,
          kind: 'context-compaction',
          level: 'success',
          phase: 'done',
          title: '上下文已压缩',
          detail: `已归档 ${result.archivedTurnIds.length} 轮历史`,
          metrics: { removedTokens: result.removedTokens },
        });
        this.applyCompaction(context, result);
      } else if (started) {
        // 已开始但无产出（摘要不合格 / 被中止）：同样收尾，避免通知一直挂着
        this.emitNotice(context, {
          id: noticeId,
          kind: 'context-compaction',
          level: 'warn',
          phase: 'error',
          title: '上下文压缩未生效，已跳过',
        });
      }
    } catch (err) {
      // 压缩失败但未中断 turn：仅在已发出开始通知时收尾成失败态，避免前端一直转圈
      if (started) {
        this.emitNotice(context, {
          id: noticeId,
          kind: 'context-compaction',
          level: 'warn',
          phase: 'error',
          title: '上下文压缩失败，已跳过',
        });
      }
      this.log.warn({ threadId: context.session.thread.id, err }, 'pressure compaction skipped');
    }
  }

  /**
   * 把压缩结果应用到内存消息链：剔除被归档 turn 的消息、前置新 summary，原地 splice 使 step.messages 同步。
   * 不重新回查 thread store，直接复用压缩前消息 + 压缩结果。
   */
  private applyCompaction(context: TurnContext, result: CompactionResult): void {
    const archived = new Set(result.archivedTurnIds);
    // 保留未归档 turn 的消息（含当前 turn 自身消息，其 turnId 不在 archivedTurnIds 中；
    // 尚未落 turn 的消息 turnId 缺失，同样保留）
    const retained = context.messages.filter((m) => m.turnId === undefined || !archived.has(m.turnId));
    context.messages.splice(0, context.messages.length, result.summary, ...retained);
  }

  /** Agent.compactThread 实现：主动压缩指定会话（候选消息由会话历史加载传入） */
  async compactThread(threadId: string, signal?: AbortSignal): Promise<CompactionResult | null> {
    if (!this.compactor) return null;
    const thread = await this.thread.getThread(threadId);
    if (!thread) return null;
    const messages = this.memory.conversation ? await this.memory.conversation.get(threadId) : [];
    return this.compactor.compactNow(thread, messages, this.modelClient, signal ?? new AbortController().signal);
  }

  /**
   * 单次模型调用（含 context-overflow 压缩恢复）。messages 已由洋葱处理器注入历史，
   * systemPrompt / tools 为构建 TurnContext 时物化的快照。
   */
  private async callModel(step: TurnStep, context: TurnContext): Promise<CallModelResult> {
    const { output } = context;

    const resolveError = (error: Error | string): CallModelResult => {
      // 已中止的 turn 不算模型失败：终态统一发 abort 帧，这里不再写 error 帧
      if (!context.signal.aborted) {
        try {
          // Error 需先取 message 再序列化，否则 error 帧的 payload 会序列化成空对象
          output.write(stampRunId(context.runId, {
            type: 'error',
            payload: { error: error instanceof Error ? error.message : error },
          }));
        } catch (e) {
          this.log.warn({ threadId: context.session.thread.id, err: e }, 'controller closed, error enqueue ignored');
        }
      }
      return { text: '', reasoning: '', toolCalls: [], usage: emptyUsage(), error };
    };

    // 单次模型调用（可被 context-overflow 重试复用）
    const attempt = async (): Promise<CallModelResult> => {
      const cleaned = ensureToolCallConsistency(step.messages);
      const request: ModelRequest = {
        system: context.systemPrompt,
        messages: cleaned,
        tools: context.tools,
        maxOutputTokens: this.maxTokens,
        temperature: this.temperature,
        reasoning: context.reasoning ?? this.reasoning,
        abortSignal: context.signal,
      };
      // pendingResult 提升到 try 外：forward 失败（含 abort）时 completionPromise 仍会 reject，
      // 而那时 attempt 已放弃 await；必须在 catch 里给它挂上处理者，否则成为游离拒绝（进程级 unhandledRejection）
      let pendingResult: ModelStreamResult | undefined;
      try {
        pendingResult = await context.modelClient.stream(request);
        const stream = pendingResult.stream.pipeThrough(createModelStreamTransformer(context.runId));
        // 已盖章的 chunk 流泵入输出写入器
        await output.forward(stream);
        return await pendingResult.result();
      } catch (e) {
        // 只吞掉这条流的完成信号（错误本身下面照常走 resolveError），不让它升到进程级
        void pendingResult?.result().catch(() => {});
        return resolveError(e instanceof Error ? e : new Error(String(e)));
      }
    };

    const first = await attempt();

    if (!first.error) {
      return first;
    }

    // context-overflow 恢复：启发式检测超限错误 → 压缩（retainTokens=0）→ 重建历史 → 重试一次
    if (this.compactor && !context.signal.aborted && isContextOverflowError(first.error)) {
      const noticeId = randomUUID();
      // 与 pressure 相同：只有真的开始压缩才发开始通知
      let started = false;
      try {
        const result = await this.compactor.compactIfNeeded(context, 'context-overflow', {
          onStart: () => {
            started = true;
            this.emitNotice(context, {
              id: noticeId,
              kind: 'context-compaction',
              level: 'warn',
              phase: 'start',
              title: '上下文超限，正在压缩…',
            });
          },
        });
        if (result) {
          this.emitNotice(context, {
            id: noticeId,
            kind: 'context-compaction',
            level: 'success',
            phase: 'done',
            title: '上下文已压缩，正在重试',
            detail: `已归档 ${result.archivedTurnIds.length} 轮历史`,
            metrics: { removedTokens: result.removedTokens },
          });
          this.applyCompaction(context, result);
          return attempt();
        }
        if (started) {
          // 已开始但无可压缩区间 / 摘要不合格：收尾后按原错误返回
          this.emitNotice(context, {
            id: noticeId,
            kind: 'context-compaction',
            level: 'warn',
            phase: 'error',
            title: '上下文压缩未生效',
          });
        }
      } catch (err) {
        if (started) {
          this.emitNotice(context, {
            id: noticeId,
            kind: 'context-compaction',
            level: 'warn',
            phase: 'error',
            title: '上下文压缩失败',
          });
        }
        this.log.warn({ threadId: context.session.thread.id, err }, 'context-overflow compaction failed');
      }
    }

    return first;
  }
}
