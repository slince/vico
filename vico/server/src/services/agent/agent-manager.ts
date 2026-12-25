import {count, desc, eq} from 'drizzle-orm';
import {schema} from '../../db/db.js';
import type {AppDb} from '../../db/db.js';
import type {ModelManager} from '../model/model-manager.js';
import type {ModelConfigRow} from '../model/types.js';
import {allocateAgentId, isUniqueViolation} from './agent-id.js';
import {
  type AgentCardInstance,
  cardsInputSchema,
  isCardConfigTooLarge,
  parseAgentCards,
  serializeAgentCards,
} from './cards.js';
import {ensureAgentHome, isValidAgentId} from '../../agent/agent-home.js';
import {
  type AgentCaller,
  type AgentDetail,
  type AgentRuntimeConfig,
  type CreateAgentInput,
  createAgentSchema,
  normalizeVoiceConfigValue,
  parseAgentVoiceConfig,
  replaceKnowledgeSchema,
  type UpdateAgentInput,
  updateAgentSchema,
} from './types.js';

const { agents } = schema;

export class AgentManager {
  constructor(
    private readonly db: AppDb,
    private readonly modelManager: ModelManager,
    private readonly workspacePath: string,
  ) {}

  async countEnabled(): Promise<number> {
    const db = this.db;
    const [row] = await db.select({ c: count() }).from(agents)
      .where(eq(agents.enabled, 1))
      .all();
    return row?.c ?? 0;
  }

  async count(): Promise<number> {
    const db = this.db;
    const [row] = await db.select({ c: count() }).from(agents)
      .all();
    return row?.c ?? 0;
  }

  /**
   * 可见性：系统全局（owner_id 为 NULL）/ 本人私有 / 已共享全员可见。
   * 私有 Agent 仅归属人可见，admin 也不在列表/详情中看到他人私有；
   * admin 的跨用户兜底管理能力保留在 canWrite，不通过可见性开放。
   */
  private canView(
    agent: Pick<AgentDetail, 'owner_id' | 'is_shared'>,
    caller: AgentCaller,
  ): boolean {
    return agent.owner_id === null
      || agent.owner_id === caller.userId
      || agent.is_shared === 1;
  }

  /**
   * 可写性：admin 可写所有；私有 Agent 仅 owner 可写；系统全局 Agent 仅 admin 可写。
   */
  private canWrite(
    agent: Pick<AgentDetail, 'owner_id'>,
    caller: AgentCaller,
  ): boolean {
    return caller.role === 'admin'
      || (agent.owner_id !== null && agent.owner_id === caller.userId);
  }

  /** 补当前调用者是否为归属人（系统全局 Agent 为 false） */
  private decorate(agent: AgentDetail, caller?: AgentCaller): AgentDetail {
    return {
      ...agent,
      is_owner: !!caller && agent.owner_id !== null && agent.owner_id === caller.userId,
    };
  }

  /**
   * 解析当前默认对话（chat）模型：优先 `is_default=1` 的 chat，退化列表中第一个 chat。
   * 环境内没有任何对话模型时返回 null，由调用方决定是否抛「未配置模型」。
   */
  private async resolveDefaultChatModel(): Promise<ModelConfigRow | null> {
    const def = await this.modelManager.getDefaultByType('chat');
    if (def) return def;
    const list = await this.modelManager.list();
    return list.find((m) => (m.model_type ?? 'chat') === 'chat') ?? null;
  }

  async list(caller: AgentCaller): Promise<AgentDetail[]> {
    const db = this.db;
    const rows = await db.select().from(agents)
      .orderBy(desc(agents.updated_at))
      .all();

    const result: AgentDetail[] = [];
    for (const a of rows) {
      const detail = await this.withLlm({ ...a });
      if (!this.canView(detail, caller)) continue;
      result.push(this.decorate(detail, caller));
    }
    return result;
  }

  /**
   * 补齐详情字段 —— 默认工作区（个人主页）恒填，
   * llm 供前端模型选择器读取 provider + model，以及对话区读取上下文窗口。列表与详情共用。
   */
  private async withLlm(detail: AgentDetail): Promise<AgentDetail> {
    // 工作区不依赖模型，先填再走模型分支，避免无模型的 Agent 拿不到
    const withWorkspace: AgentDetail = {
      ...detail,
      workspace: this.resolveWorkspace(detail.id),
      // 语音参数以解析后的对象下发，前端不必再处理 JSON 字符串
      voice: parseAgentVoiceConfig(detail.voice_config),
      // 首页卡片同理：解析成实例数组，顺序即展示顺序
      cards: parseAgentCards(detail.card_config),
    };

    if (!withWorkspace.model_id) return withWorkspace;

    const model = await this.modelManager.getById(withWorkspace.model_id);
    if (!model) return withWorkspace;

    return {
      ...withWorkspace,
      llm: {
        provider: model.provider,
        model: model.model_name,
        context_window: model.context_window,
        max_output_tokens: model.max_output_tokens,
      },
    };
  }

  async getById(id: string, caller?: AgentCaller): Promise<AgentDetail | null> {
    const db = this.db;
    const agent = await db.select().from(agents)
      .where(eq(agents.id, id))
      .get();

    if (!agent) return null;
    const detail = await this.withLlm({ ...agent });
    if (caller && !this.canView(detail, caller)) return null;
    return this.decorate(detail, caller);
  }

  /**
   * 按 id 查询 Agent 名称。
   * agentId 为全局唯一 UUID。
   */
  async getName(agentId: string): Promise<string | undefined> {
    const db = this.db;
    const agent = await db
      .select({ name: agents.name })
      .from(agents)
      .where(eq(agents.id, agentId))
      .get();
    return agent?.name;
  }

  /**
   * 解析 Agent 的运行时配置。
   *
   * Agent 不存在、未绑定有效模型时直接抛错（调用方不区分「找不到」与「不可运行」）：
   * 两者对使用者是同一件事——去修这个 Agent。
   */
  async getAgentRuntimeConfig(agentId: string): Promise<AgentRuntimeConfig> {
    const db = this.db;
    const agent = await db.select().from(agents)
      .where(eq(agents.id, agentId))
      .get();
    if (!agent) throw new Error('Agent not found');

    let model: AgentRuntimeConfig['model'] | null = null;
    if (agent.model_id) {
      model = await this.modelManager.getById(agent.model_id);
    }
    // 不做默认模型兜底：绑定的模型为空、或记录已被删除，即视为该 Agent 不可运行。
    //
    // 静默退到默认对话模型会让用户以为在用 A 模型、实际跑的是 B，这种错配比直接报错
    // 更难排查；前端（侧边栏、设置面板）依据「模型不可用」提示用户重新选择。
    if (!model) {
      throw new Error(`Agent「${agent.name}」未绑定有效模型，请先为其选择模型`);
    }

    const instructions = agent.system_prompt || 'You are a helpful assistant.';

    // 技能与工具一律取环境级配置，这里只带出 Agent 自身的运行参数
    return {
      model,
      instructions,
      agent,
      // 默认工作区 = Agent 个人主页（`~/vico/agents/{id}`）；id 无法安全拼路径时回退环境级工作区
      workspace: this.resolveWorkspace(agent.id),
    };
  }

  /**
   * Agent 的默认工作区（绝对路径）。
   *
   * 正常取个人主页 `~/vico/agents/{id}`，并顺带确保目录存在；
   * 存量异常 id（含非法字符，无法安全拼路径）回退到环境级工作区。
   */
  private resolveWorkspace(agentId: string): string {
    return isValidAgentId(agentId) ? ensureAgentHome(agentId) : this.workspacePath;
  }

  async create(input: unknown, caller: AgentCaller): Promise<AgentDetail> {
    const data = createAgentSchema.parse(input) as CreateAgentInput;
    const db = this.db;
    const now = Date.now();

    // 未显式指定模型时，绑定默认对话模型（is_default=1 的 chat，退化第一个 chat），
    // 保证新建 Agent 即可用；环境内若没有任何对话模型则保持空，运行时按「未配置模型」报错。
    let modelId = data.model_id;
    if (!modelId) {
      modelId = (await this.resolveDefaultChatModel())?.id ?? '';
    }

    // id 由名称派生（汉字转拼音 slug），冲突时自动加序号后缀；
    // 并发下仍可能与唯一约束撞车，捕获后重新分配，最多重试 3 次。
    for (let attempt = 0; attempt < 3; attempt++) {
      const id = await allocateAgentId(data.name, async (candidate) => {
        const row = await db.select({ id: agents.id }).from(agents)
          .where(eq(agents.id, candidate)).get();
        return !!row;
      });

      try {
        await db.insert(agents).values({
          id,
          name: data.name,
          avatar_icon: data.avatar_icon,
          avatar_color: data.avatar_color,
          system_prompt: data.system_prompt,
          model_id: modelId,
          temperature: data.temperature,
          max_steps: data.max_steps,
          rag_mode: data.rag_mode,
          voice_asr_model_id: data.voice_asr_model_id ?? null,
          voice_tts_model_id: data.voice_tts_model_id ?? null,
          voice_config: normalizeVoiceConfigValue(data.voice_config),
          enabled: 1,
          owner_id: caller.userId,
          is_shared: data.is_shared ? 1 : 0,
          created_at: now,
          updated_at: now,
        }).run();
        // 落地个人主页目录，保证「文件」页签与首条会话的工作区立刻可用
        this.resolveWorkspace(id);
        return (await this.getById(id, caller))!;
      } catch (err) {
        if (!isUniqueViolation(err) || attempt === 2) throw err;
      }
    }

    throw new Error('创建 Agent 失败：无法分配唯一的 id');
  }

  async update(id: string, input: unknown, caller: AgentCaller): Promise<void> {
    const db = this.db;

    const existing = await db.select({
      id: agents.id,
      is_default: agents.is_default,
      owner_id: agents.owner_id,
    }).from(agents)
      .where(eq(agents.id, id))
      .get();
    if (!existing) throw new Error('Agent not found');
    if (!this.canWrite(existing, caller)) throw new Error('Forbidden');

    const parsed = updateAgentSchema.parse(input) as UpdateAgentInput;
    const updateData: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v !== undefined) updateData[k] = v;
    }

    // is_shared 入参为布尔，落库统一转 0/1
    if ('is_shared' in updateData) {
      updateData.is_shared = updateData.is_shared ? 1 : 0;
    }

    if (existing.is_default === 1 && updateData.enabled === 0) {
      throw new Error('Cannot disable the default agent');
    }

    // voice_config 允许前端直接传对象，落库前统一序列化为字符串（null 表示清空）
    if ('voice_config' in updateData) {
      updateData.voice_config = normalizeVoiceConfigValue(updateData.voice_config);
    }

    if (Object.keys(updateData).length === 0) return;

    updateData.updated_at = Date.now();
    await db.update(agents).set(updateData)
      .where(eq(agents.id, id))
      .run();
  }

  async remove(id: string, caller: AgentCaller): Promise<void> {
    const db = this.db;
    const agent = await db.select({
      is_default: agents.is_default,
      owner_id: agents.owner_id,
    }).from(agents)
      .where(eq(agents.id, id))
      .get();
    if (!agent) return;
    if (!this.canWrite(agent, caller)) throw new Error('Forbidden');
    if (agent.is_default === 1) {
      throw new Error('Cannot delete the default agent');
    }
    await db.delete(agents).where(eq(agents.id, id)).run();
  }

  async getDefault(): Promise<AgentDetail | null> {
    const db = this.db;
    const agent = await db.select().from(agents)
      .where(eq(agents.is_default, 1))
      .get();
    if (!agent) return null;
    return this.getById(agent.id);
  }

  /** 读取 Agent 首页卡片列表（已解析；脏数据降级为空数组） */
  async getCards(id: string): Promise<AgentCardInstance[]> {
    const db = this.db;
    const row = await db.select({ card_config: agents.card_config }).from(agents)
      .where(eq(agents.id, id))
      .get();
    if (!row) throw new Error('Agent not found');
    return parseAgentCards(row.card_config);
  }

  /**
   * 整体替换 Agent 首页卡片列表（顺序即展示顺序）。
   *
   * 单卡 config 超限抛 `Card config is too large`，由路由转 413。
   */
  async replaceCards(id: string, input: unknown, caller: AgentCaller): Promise<AgentCardInstance[]> {
    const { cards } = cardsInputSchema.parse(input);
    for (const card of cards) {
      if (isCardConfigTooLarge(card.config)) throw new Error('Card config is too large');
    }

    const db = this.db;
    const existing = await db.select({ id: agents.id, owner_id: agents.owner_id }).from(agents)
      .where(eq(agents.id, id))
      .get();
    if (!existing) throw new Error('Agent not found');
    if (!this.canWrite(existing, caller)) throw new Error('Forbidden');

    const next = cards.map((card) => ({
      id: card.id,
      type: card.type,
      config: card.config ?? {},
      ...(card.size ? { size: card.size } : {}),
      ...(card.height ? { height: card.height } : {}),
    })) as AgentCardInstance[];

    await db.update(agents)
      .set({ card_config: serializeAgentCards(next), updated_at: Date.now() })
      .where(eq(agents.id, id))
      .run();
    return next;
  }

  async replaceKnowledge(id: string, input: unknown, caller: AgentCaller): Promise<void> {
    const { kb_id } = replaceKnowledgeSchema.parse(input);
    const db = this.db;

    const existing = await db.select({ id: agents.id, owner_id: agents.owner_id }).from(agents)
      .where(eq(agents.id, id))
      .get();
    if (!existing) throw new Error('Agent not found');
    if (!this.canWrite(existing, caller)) throw new Error('Forbidden');

    await db.update(agents)
      .set({ kb_id: kb_id ?? null, updated_at: Date.now() })
      .where(eq(agents.id, id))
      .run();
  }
}
