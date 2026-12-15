import { z } from 'zod';
import type { ModelConfigRow } from '../model/types.js';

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
  created_at: number;
  updated_at: number;
}

/** Agent 详情/列表类型 */
export interface AgentDetail extends AgentRow {
  /** 默认工作区绝对路径（`~/vico/agents/{id}` 展开后），由 list()/getById() 填充 */
  workspace?: string;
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
  /** Agent 详情 */
  agent: AgentDetail;
  /** 模型配置 */
  model: ModelConfigRow;
  /** 编译后的基础系统指令（system_prompt + Skill 提示词），不含任务级动态内容 */
  instructions: string;
  /** 默认工作区绝对路径（Agent 个人主页 `~/vico/agents/{id}`；id 非法时回退全局配置的 fs.base_path） */
  workspace?: string;
}

// ── Zod 输入校验 schema ──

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
});

export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;

/** 设置/替换 Agent 绑定的知识库（单 KB） */
export const replaceKnowledgeSchema = z.object({
  kb_id: z.string().nullable().optional(),
  mode: z.string().optional().default('auto'),
});

export type ReplaceKnowledgeInput = z.infer<typeof replaceKnowledgeSchema>;
