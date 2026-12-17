import {eq} from 'drizzle-orm';
import {v4 as uuid} from 'uuid';
import {schema} from '../../db/db.js';
import type {AppDb} from '../../db/db.js';
import {decryptApiKey, encryptApiKey} from '../../lib/crypto.js';
import type {ModelConfigRow, ModelParams} from './types.js';

const { model_configs } = schema;

/**
 * 把 DB 中的 JSON 字符串参数解析成对象。
 *
 * 空值 / 非法 JSON 一律返回 null —— 参数是可选增强，脏数据不能阻断模型读取。
 *
 * @param raw - `model_configs.params` 原始字符串
 * @returns 解析后的参数对象；无参数或解析失败时为 null
 */
export function parseModelParams(raw: string | null | undefined): ModelParams | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as ModelParams)
      : null;
  } catch {
    return null;
  }
}

/**
 * 把参数对象序列化为 DB 字符串。
 *
 * 空对象按 null 存储，避免库里出现大量 `{}` 影响判空。
 */
function stringifyModelParams(params: ModelParams | null | undefined): string | null {
  if (!params || Object.keys(params).length === 0) return null;
  return JSON.stringify(params);
}


/**
 * 模型管理服务。
 * 封装 LLM 模型配置的 CRUD 和加密/解密逻辑。
 */
export class ModelManager {
  constructor(private readonly db: AppDb) {}

  /** 获取所有模型配置 */
  async list(): Promise<ModelConfigRow[]> {
    const db = this.db;
    const rows = await db.select().from(model_configs).all();
    return rows.map((r) => ({
      ...r,
      api_key: decryptApiKey(r.api_key),
      params: parseModelParams(r.params),
    })) as ModelConfigRow[];
  }

  /** 按 ID 获取模型配置 */
  async getById(id: string): Promise<ModelConfigRow | null> {
    const db = this.db;
    const row = await db.select().from(model_configs)
      .where(eq(model_configs.id, id))
      .get();
    if (!row) return null;
    return {
      ...row,
      api_key: decryptApiKey(row.api_key),
      params: parseModelParams(row.params),
    } as ModelConfigRow;
  }

  /**
   * 按类型取默认模型（`is_default=1`）。
   *
   * 供语音、向量等非对话链路使用：它们不绑定 Agent，只认类型默认。
   *
   * @param modelType - 模型类型（asr / tts / ...）
   * @returns 默认模型；未配置时返回 null
   */
  async getDefaultByType(modelType: string): Promise<ModelConfigRow | null> {
    const db = this.db;
    const row = await db.select().from(model_configs)
      .where(eq(model_configs.model_type, modelType))
      .all()
      .then((rows) => rows.find((r) => r.is_default === 1));
    if (!row) return null;
    return {
      ...row,
      api_key: decryptApiKey(row.api_key),
      params: parseModelParams(row.params),
    } as ModelConfigRow;
  }

  /** 新增模型配置，若设为默认则先取消同类型下的其他默认 */
  async create(data: Omit<ModelConfigRow, 'id' | 'created_at'>): Promise<ModelConfigRow> {
    const db = this.db;
    const id = uuid();
    const now = Date.now();
    const modelType = data.model_type ?? 'chat';
    const isDefault = data.is_default ? 1 : 0;
    if (isDefault) {
      await db.update(model_configs).set({ is_default: 0 })
        .where(eq(model_configs.model_type, modelType)).run();
    }
    await db.insert(model_configs).values({
      id, provider: data.provider, model_name: data.model_name,
      api_key: encryptApiKey(data.api_key), base_url: data.base_url || null,
      model_type: modelType,
      is_default: isDefault,
      context_window: data.context_window ?? null,
      max_output_tokens: data.max_output_tokens ?? null,
      params: stringifyModelParams(data.params),
      created_at: now,
    }).run();
    return (await this.getById(id))!;
  }

  /** 更新模型配置，若设为默认则先取消目标类型下的其他默认 */
  async update(id: string, data: Partial<ModelConfigRow>): Promise<void> {
    const db = this.db;
    const existing = await db.select().from(model_configs)
      .where(eq(model_configs.id, id)).get();
    if (!existing) return;
    const targetType = data.model_type ?? existing.model_type;
    if (data.is_default === 1) {
      await db.update(model_configs).set({ is_default: 0 })
        .where(eq(model_configs.model_type, targetType)).run();
    }
    const updateData: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (v !== undefined && k !== 'id' && k !== 'created_at') {
        // params 是对象，入库前序列化；api_key 需要加密；其余字段原样写入
        if (k === 'params') updateData[k] = stringifyModelParams(v as ModelParams | null);
        else updateData[k] = k === 'api_key' ? encryptApiKey(v as string) : v;
      }
    }
    if (Object.keys(updateData).length > 0) {
      await db.update(model_configs).set(updateData)
        .where(eq(model_configs.id, id))
        .run();
    }
  }

  /** 删除模型配置 */
  async remove(id: string): Promise<void> {
    await this.db.delete(model_configs)
      .where(eq(model_configs.id, id))
      .run();
  }
}
