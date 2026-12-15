/**
 * Agent 个人主页 — 目录约定与路径拼接的唯一事实来源。
 *
 * 一个 Agent 拥有一份独立的个人主页目录，其下按用途分子目录：
 *
 *   ~/vico/agents/{agent-id}/
 *   ├── skills/     # 个人技能（SKILL.md 目录约定）
 *   └── memory/     # 个人长期记忆
 *   （其余文件：便签、草稿等，由模型自行管理）
 *
 * 路径统一以 `~` 形式对外展示（提示词里更易读），读取磁盘前再经 `expandHome` 展开。
 */
import { mkdirSync } from 'node:fs';

import { expandHome } from '../lib/path.js';

/** Agent id 允许的字符集（用于路径拼接前的校验，防目录穿越） */
export const AGENT_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/** 个人主页默认根目录（`~` 形式） */
export const AGENT_HOME_ROOT = '~/vico/agents';

/**
 * 校验 Agent id 是否可以安全用于路径拼接。
 *
 * @param agentId - Agent id
 * @returns 合法返回 true
 */
export function isValidAgentId(agentId: string): boolean {
  return AGENT_ID_PATTERN.test(agentId);
}

/**
 * 拼接个人主页下的路径。
 *
 * @param agentId - Agent id
 * @param sub - 子目录名（如 `skills` / `memory`）；省略时返回主页本身
 * @param root - 主页根目录，默认 {@link AGENT_HOME_ROOT}
 * @returns 形如 `~/vico/agents/{agent-id}/skills` 的路径（`~` 形式）
 */
export function agentSubDir(agentId: string, sub?: string, root: string = AGENT_HOME_ROOT): string {
  const base = `${root.replace(/\/+$/, '')}/${agentId}`;
  return sub ? `${base}/${sub}` : base;
}

/**
 * Agent 个人主页目录（`~` 形式）。
 *
 * @param agentId - Agent id
 * @param root - 主页根目录，默认 {@link AGENT_HOME_ROOT}
 * @returns 形如 `~/vico/agents/{agent-id}` 的路径
 */
export function agentHomePath(agentId: string, root: string = AGENT_HOME_ROOT): string {
  return agentSubDir(agentId, undefined, root);
}

/**
 * Agent 个人主页目录（绝对路径，`~` 已展开）。
 *
 * 作为 Agent 的默认工作区使用：`AgentRuntimeConfig.workspace` 取这个值，
 * 于是新建会话时 `metadata.workspace` 落库为 Agent 自己的主页，
 * 每个 Agent 的会话天然相互隔离，且与右侧「文件」页签同根。
 *
 * @param agentId - Agent id
 * @param root - 主页根目录，默认 {@link AGENT_HOME_ROOT}
 * @returns 形如 `/Users/xxx/vico/agents/{agent-id}` 的绝对路径
 */
export function agentHomeAbsolutePath(agentId: string, root: string = AGENT_HOME_ROOT): string {
  return expandHome(agentHomePath(agentId, root));
}

/**
 * 确保 Agent 个人主页目录存在（幂等），返回绝对路径。
 *
 * Agent 创建时调用，避免「首次打开文件页签 / 首次对话」前目录不存在导致的空视图。
 *
 * @param agentId - Agent id
 * @param root - 主页根目录，默认 {@link AGENT_HOME_ROOT}
 * @returns 主页绝对路径
 */
export function ensureAgentHome(agentId: string, root: string = AGENT_HOME_ROOT): string {
  const abs = agentHomeAbsolutePath(agentId, root);
  mkdirSync(abs, { recursive: true });
  return abs;
}