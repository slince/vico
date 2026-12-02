import {count, desc, eq} from 'drizzle-orm';
import {v4 as uuid} from 'uuid';
import {schema} from '../../db/db.js';
import type {AppDb} from '../../db/db.js';
import type {ModelManager} from '../model/model-manager.js';
import {
  type AgentDetail,
  type AgentRuntimeConfig,
  type BuiltinToolsConfig,
  type CreateAgentInput,
  createAgentSchema,
  replaceKnowledgeSchema,
  replaceSkillsSchema,
  type UpdateAgentInput,
  updateAgentSchema,
} from './types.js';

const { agents } = schema;

/** 将 DB 中的 skills JSON 字符串解析为名称数组（容错） */
function parseSkills(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((s): s is string => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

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

  async list(): Promise<AgentDetail[]> {
    const db = this.db;
    const rows = await db.select().from(agents)
      .orderBy(desc(agents.updated_at))
      .all();

    const result: AgentDetail[] = [];
    for (const a of rows) {
      const detail = { ...a, skills: parseSkills(a.skills) } as AgentDetail;
      // 解析模型配置，供前端模型选择器读取 provider + model
      if (a.model_id) {
        const model = await this.modelManager.getById(a.model_id);
        if (model) {
          detail.llm = {
            provider: model.provider,
            model: model.model_name,
            context_window: model.context_window,
            max_output_tokens: model.max_output_tokens,
          };
        }
      }
      result.push(detail);
    }
    return result;
  }

  async getById(id: string): Promise<AgentDetail | null> {
    const db = this.db;
    const agent = await db.select().from(agents)
      .where(eq(agents.id, id))
      .get();

    if (!agent) return null;
    return { ...agent, skills: parseSkills(agent.skills) } as AgentDetail;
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

  async getAgentRuntimeConfig(agentId: string): Promise<AgentRuntimeConfig | null> {
    const db = this.db;
    const agent = await db.select().from(agents)
      .where(eq(agents.id, agentId))
      .get();
    if (!agent) throw new Error('Agent not found');

    let model: AgentRuntimeConfig['model'] | null = null;
    if (agent.model_id) {
      model = await this.modelManager.getById(agent.model_id);
    }
    if (!model) throw new Error('未配置模型，请先在模型管理中至少添加一个模型');

    const instructions = agent.system_prompt || 'You are a helpful assistant.';

    let builtin_tools: BuiltinToolsConfig = {};
    try {
      builtin_tools = JSON.parse(agent.builtin_tools || '{}');
    } catch { /* use empty default */ }

    return {
      model,
      instructions,
      agent: { ...agent, skills: parseSkills(agent.skills) } as AgentDetail,
      workspace: this.workspacePath,
      builtin_tools,
    };
  }

  async create(input: unknown): Promise<AgentDetail> {
    const data = createAgentSchema.parse(input) as CreateAgentInput;
    const db = this.db;
    const id = uuid();
    const now = Date.now();

    await db.insert(agents).values({
      id,
      name: data.name,
      avatar_icon: data.avatar_icon,
      avatar_color: data.avatar_color,
      system_prompt: data.system_prompt,
      model_id: data.model_id,
      temperature: data.temperature,
      max_steps: data.max_steps,
      rag_mode: data.rag_mode,
      builtin_tools: JSON.stringify(data.builtin_tools ?? {}),
      skills: JSON.stringify(data.skills ?? []),
      enabled: 1,
      created_at: now,
      updated_at: now,
    }).run();
    return (await this.getById(id))!;
  }

  async update(id: string, input: unknown): Promise<void> {
    const db = this.db;

    const existing = await db.select({ id: agents.id, is_default: agents.is_default }).from(agents)
      .where(eq(agents.id, id))
      .get();
    if (!existing) throw new Error('Agent not found');

    const parsed = updateAgentSchema.parse(input) as UpdateAgentInput;
    const updateData: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v !== undefined) updateData[k] = v;
    }

    if (existing.is_default === 1 && 'system_prompt' in updateData) {
      throw new Error('Cannot modify system prompt of the default agent');
    }
    if (existing.is_default === 1 && updateData.enabled === 0) {
      throw new Error('Cannot disable the default agent');
    }

    if (Object.keys(updateData).length === 0) return;

    if (updateData.builtin_tools !== undefined) {
      updateData.builtin_tools = JSON.stringify(updateData.builtin_tools);
    }
    if (updateData.skills !== undefined) {
      updateData.skills = JSON.stringify(updateData.skills);
    }

    updateData.updated_at = Date.now();
    await db.update(agents).set(updateData)
      .where(eq(agents.id, id))
      .run();
  }

  async remove(id: string): Promise<void> {
    const db = this.db;
    const agent = await db.select({ is_default: agents.is_default }).from(agents)
      .where(eq(agents.id, id))
      .get();
    if (!agent) return;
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

  async replaceKnowledge(id: string, input: unknown): Promise<void> {
    const { kb_id, mode } = replaceKnowledgeSchema.parse(input);
    const db = this.db;

    await db.update(agents)
      .set({ kb_id: kb_id ?? null, updated_at: Date.now() })
      .where(eq(agents.id, id))
      .run();
  }

  /** 设置/替换 Agent 绑定的 Skill 名称列表 */
  async replaceSkills(id: string, input: unknown): Promise<void> {
    const { skills } = replaceSkillsSchema.parse(input);
    const db = this.db;

    await db.update(agents)
      .set({ skills: JSON.stringify(skills), updated_at: Date.now() })
      .where(eq(agents.id, id))
      .run();
  }
}
