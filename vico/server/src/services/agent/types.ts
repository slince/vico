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
  builtin_tools: string;  // JSON string（历史遗留列：运行时不消费，Agent 统一使用环境级工具集）
  skills: string;  // JSON string of string[]（历史遗留列：运行时不消费，Agent 统一使用环境级技能集）
  kb_id: string | null;
  is_default: number;
  created_at: number;
  updated_at: number;
}

/** Agent 详情/列表类型 — skills 已解析为名称数组 */
export interface AgentDetail extends Omit<AgentRow, 'skills'> {
  skills: string[];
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
 * 不含技能绑定与内置工具开关：Agent 一律读取环境级（容器装配的）技能集与工具集。
 */
export interface AgentRuntimeConfig {
  /** Agent 详情（去掉 skills 绑定，运行期不参与装配） */
  agent: Omit<AgentDetail, 'skills'>;
  /** 模型配置 */
  model: ModelConfigRow;
  /** 编译后的基础系统指令（system_prompt + Skill 提示词），不含任务级动态内容 */
  instructions: string;
  /** 工作空间路径（来自全局配置） */
  workspace?: string;
}

// ── Zod 输入校验 schema ──

/** 内置工具 entry 的 Zod 校验 */
const builtinToolEntrySchema = z.union([
  z.boolean(),
  z.object({
    enabled: z.boolean(),
    need_approval: z.boolean().optional(),
  }),
]);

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
  builtin_tools: z.record(z.string(), builtinToolEntrySchema).optional().default({}),
  skills: z.array(z.string()).optional().default([]),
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
  builtin_tools: z.record(z.string(), builtinToolEntrySchema).optional(),
  skills: z.array(z.string()).optional(),
});

export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;

/** 设置/替换 Agent 绑定的 Skill（名称数组） */
export const replaceSkillsSchema = z.object({
  skills: z.array(z.string()),
});

export type ReplaceSkillsInput = z.infer<typeof replaceSkillsSchema>;

/** 设置/替换 Agent 绑定的知识库（单 KB） */
export const replaceKnowledgeSchema = z.object({
  kb_id: z.string().nullable().optional(),
  mode: z.string().optional().default('auto'),
});

export type ReplaceKnowledgeInput = z.infer<typeof replaceKnowledgeSchema>;
