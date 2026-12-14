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