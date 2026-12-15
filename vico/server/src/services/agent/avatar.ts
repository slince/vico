/**
 * Agent 头像预设 — 图标 key 与底色 key 的唯一事实来源（服务端）。
 *
 * 与前端 `web/src/components/agent-avatar.tsx` 中的
 * `AGENT_AVATAR_ICONS` / `AGENT_AVATAR_COLORS` 必须保持一致：
 * 存库只存 key，渲染时按 key 取图标组件与配色。
 */

/** 可选头像图标 key */
export const AGENT_AVATAR_ICON_KEYS = [
  'bot',
  'sparkles',
  'brain',
  'rocket',
  'star',
  'wand',
  'code',
  'book',
  'flask',
] as const;

/** 可选头像底色 key */
export const AGENT_AVATAR_COLOR_KEYS = [
  'slate',
  'blue',
  'violet',
  'emerald',
  'amber',
  'rose',
] as const;

export type AgentAvatarIcon = (typeof AGENT_AVATAR_ICON_KEYS)[number];
export type AgentAvatarColor = (typeof AGENT_AVATAR_COLOR_KEYS)[number];

export const DEFAULT_AVATAR_ICON: AgentAvatarIcon = 'bot';
export const DEFAULT_AVATAR_COLOR: AgentAvatarColor = 'slate';