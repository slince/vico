import { z } from 'zod';
import type { ModelConfigRow } from '../model/types.js';
import type { AgentCardInstance } from './cards.js';

/** 调用者身份（由路由/工具从会话解析后传入） */
export interface AgentCaller {
  userId: string;
  role: string;
}

// ── DB 行类型 ──

/** agents 表行类型，与 Drizzle schema 对齐 */
export interface AgentRow {
  id: string;
  name: string;
  /** 头像图标 key */
  avatar_icon: string;
  /** 头像底色 key */
  avatar_color: string;
  system_prompt: string;
  model_id: string;
  temperature: number;
  rag_mode: string;
  max_steps: number;
  enabled: number;
  kb_id: string | null;
  is_default: number;
  /** 归属用户 id；NULL = 系统全局 Agent */
  owner_id: string | null;
  /** 是否共享：0 私有，1 共享；owner_id 为 NULL 时恒可见 */
  is_shared: number;
  /** 语音识别模型 id（`model_configs.id`，type=asr）；空 = 跟随该类型全局默认 */
  voice_asr_model_id: string | null;
  /** 语音合成模型 id（`model_configs.id`，type=tts）；空 = 跟随该类型全局默认 */
  voice_tts_model_id: string | null;
  /** 语音行为参数（JSON 字符串）：`{ enabled, voice_id, speed, locale, style }` */
  voice_config: string | null;
  /** 首页自定义卡片实例（JSON 字符串）：`[{ id, type, config }]`，顺序即展示顺序 */
  card_config: string | null;
  created_at: number;
  updated_at: number;
}

/**
 * Agent 语音行为参数（`agents.voice_config` 解析后的形态）。
 *
 * 与模型配置的关系：模型绑定 provider / endpoint / key，
 * 这里的 `voice_id` / `speed` 表达「这个 Agent 的人格声线」，优先级高于模型参数里的默认音色。
 */
export interface AgentVoiceConfig {
  /** 是否在聊天页展示语音入口 */
  enabled?: boolean;
  /** 音色 id（TTS 供应商的音色标识）；空则用模型 `params.voice_id` */
  voice_id?: string;
  /** 语速倍率，1 为原速 */
  speed?: number;
  /** 识别语言（BCP-47），如 zh-CN */
  locale?: string;
  /** 情绪 / 风格等供应商扩展参数 */
  style?: string;
}

/**
 * 解析 `agents.voice_config` 字符串。
 *
 * 脏数据 / 空串 / 非对象一律返回 null —— 语音是增强能力，配置坏了只降级不阻断。
 *
 * @param raw - DB 中的 JSON 字符串
 * @returns 解析后的语音参数；无配置或非法时为 null
 */
export function parseAgentVoiceConfig(raw: string | null | undefined): AgentVoiceConfig | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as AgentVoiceConfig)
      : null;
  } catch {
    return null;
  }
}

/** Agent 详情/列表类型 */
export interface AgentDetail extends AgentRow {
  /** 默认工作区绝对路径（`~/vico/agents/{id}` 展开后），由 list()/getById() 填充 */
  workspace?: string;
  /** 解析后的语音行为参数（由 `voice_config` 解析而来），由 list()/getById() 填充 */
  voice?: AgentVoiceConfig | null;
  /** 解析后的首页卡片列表（由 `card_config` 解析而来），由 list()/getById() 填充 */
  cards?: AgentCardInstance[];
  /** 当前调用者是否为归属人（由 manager 按 caller 派生；系统全局 Agent 为 false） */
  is_owner?: boolean;
  /** 解析后的 LLM 模型信息（provider + model + 上下文窗口/输出上限），由 list() 填充；详情等其它场景可能为空 */
  llm?: {
    provider: string;
    model: string;
    context_window: number | null;
    max_output_tokens: number | null;
  };
}

// ── 运行时配置 ──

/**
 * Agent 运行时配置。
 *
 * 一次性解析 Agent 运行所需的所有参数（模型、指令、选项），
 * 供 agentProxy 通过 requestContext 直接同步读取，避免在执行路径中
 * 反复查询 DB。
 *
 * 不含技能与内置工具配置：两者均为环境级（由容器装配），不按 Agent 绑定。
 */
export interface AgentRuntimeConfig {
  /**
   * `agents` 表原始行，未经 `withLlm()` / `decorate()` 加工。
   *
   * 这里刻意不是 {@link AgentDetail}：`voice` / `cards` / `llm` / `is_owner` 是面向
   * API 响应的派生字段，运行时用不到（`voice` / `cards` 属于前端展示配置，
   * `llm` 与运行时 `model` 重复，`is_owner` 随调用者变化）。
   */
  agent: AgentRow;
  /** 模型配置 */
  model: ModelConfigRow;
  /**
   * 基础系统指令：`agents.system_prompt` 原文（为空时取一句默认话），不做任何拼接。
   *
   * 技能目录不在这里：`SkillProcessor` 每轮从 SkillRegistry 读取全量技能，
   * 渲染成 `<available_skills>` 段注册进 systemPrompt，动态 loader 新增的技能下一轮即可见。
   */
  instructions: string;
  /** 默认工作区绝对路径（Agent 个人主页 `~/vico/agents/{id}`；id 非法时回退全局配置的 fs.base_path） */
  workspace?: string;
}

// ── Zod 输入校验 schema ──

/**
 * `voice_config` 的入参形状：对象（推荐）或 JSON 字符串。
 *
 * 落库统一走 {@link normalizeVoiceConfigValue}，DB 列始终是字符串。
 */
export const voiceConfigInputSchema = z.union([
  z.string(),
  z.record(z.string(), z.unknown()),
]);

/**
 * 把 `voice_config` 入参归一化成可以落库的字符串。
 *
 * 空串 / 空对象 / 非法值一律返回 null —— 语音是增强能力，脏数据只降级不阻断。
 */
export function normalizeVoiceConfigValue(raw: unknown): string | null {
  if (raw == null) return null;
  if (typeof raw === 'string') return raw.trim() === '' ? null : raw;
  if (typeof raw === 'object') {
    const keys = Object.keys(raw as Record<string, unknown>);
    if (keys.length === 0) return null;
    try {
      return JSON.stringify(raw);
    } catch {
      return null;
    }
  }
  return null;
}

/** 创建 Agent 的输入校验 */
export const createAgentSchema = z.object({
  name: z.string().min(1, 'Agent 名称不能为空'),
  avatar_icon: z.string().max(32).optional().default('bot'),
  avatar_color: z.string().max(24).optional().default('slate'),
  system_prompt: z.string().optional().default(''),
  model_id: z.string().optional().default(''),
  temperature: z.number().min(0).max(2).optional().default(0.7),
  max_steps: z.number().int().positive().optional().default(10),
  rag_mode: z.string().optional().default('auto'),
  voice_asr_model_id: z.string().nullable().optional().default(null),
  voice_tts_model_id: z.string().nullable().optional().default(null),
  // 是否共享给其他成员；owner_id 由服务端注入，不接受前端传入
  is_shared: z.boolean().optional().default(false),
  // 既接受已序列化的 JSON 字符串，也接受前端直接传的对象
  voice_config: voiceConfigInputSchema.nullable().optional().default(null),
});

export type CreateAgentInput = z.infer<typeof createAgentSchema>;

/** 更新 Agent 的输入校验（所有字段可选） */
export const updateAgentSchema = z.object({
  name: z.string().min(1).optional(),
  avatar_icon: z.string().max(32).optional(),
  avatar_color: z.string().max(24).optional(),
  system_prompt: z.string().optional(),
  model_id: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  max_steps: z.number().int().positive().optional(),
  rag_mode: z.string().optional(),
  kb_id: z.string().nullable().optional(),
  enabled: z.number().min(0).max(1).optional(),
  is_shared: z.boolean().optional(),
  // 语音：模型 id 传 null 表示「清除覆盖、跟随全局默认」
  voice_asr_model_id: z.string().nullable().optional(),
  voice_tts_model_id: z.string().nullable().optional(),
  // 传对象（推荐）或已序列化的 JSON 字符串；null 表示清空
  voice_config: voiceConfigInputSchema.nullable().optional(),
});

export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;

/** 设置/替换 Agent 绑定的知识库（单 KB） */
export const replaceKnowledgeSchema = z.object({
  kb_id: z.string().nullable().optional(),
  mode: z.string().optional().default('auto'),
});

export type ReplaceKnowledgeInput = z.infer<typeof replaceKnowledgeSchema>;
