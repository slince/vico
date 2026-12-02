import {
  Bot,
  Brain,
  BookOpen,
  Code2,
  FlaskConical,
  Rocket,
  Sparkles,
  Star,
  Wand2,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Agent 内置头像图标表 — 存库只存 key，渲染时按 key 取组件。
 * 新增图标时同时补 i18n `agents.avatar.icons.<key>` 文案。
 */
export const AGENT_AVATAR_ICONS: Record<string, LucideIcon> = {
  bot: Bot,
  sparkles: Sparkles,
  brain: Brain,
  rocket: Rocket,
  star: Star,
  wand: Wand2,
  code: Code2,
  book: BookOpen,
  flask: FlaskConical,
};

export const DEFAULT_AVATAR_ICON = 'bot';
export const DEFAULT_AVATAR_COLOR = 'slate';

/**
 * 头像色板 — 底色用 10% 透明度，图标用实色，深浅色模式自动适配。
 */
export const AGENT_AVATAR_COLORS: Record<string, string> = {
  slate: 'bg-slate-500/10 text-slate-600 dark:text-slate-300',
  blue: 'bg-blue-500/10 text-blue-600 dark:text-blue-400',
  violet: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  emerald: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  amber: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  rose: 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
};

export interface AgentAvatarProps {
  /** 图标 key，非法值回退默认图标 */
  icon?: string | null;
  /** 底色 key，非法值回退默认色 */
  color?: string | null;
  /** 无障碍标签用 */
  name?: string | null;
  /** 尺寸覆盖，默认 size-8 */
  className?: string;
}

/**
 * Agent 头像 — 内置图标 + 底色，列表、侧边栏、对话顶部统一复用。
 */
export function AgentAvatar({ icon, color, name, className }: AgentAvatarProps) {
  const Icon = AGENT_AVATAR_ICONS[icon ?? ''] ?? AGENT_AVATAR_ICONS[DEFAULT_AVATAR_ICON];
  const tone = AGENT_AVATAR_COLORS[color ?? ''] ?? AGENT_AVATAR_COLORS[DEFAULT_AVATAR_COLOR];

  return (
    <div
      role="img"
      aria-label={name ?? 'Agent'}
      className={cn(
        'flex size-8 shrink-0 items-center justify-center rounded-full',
        tone,
        className,
      )}
    >
      <Icon className="size-[55%]" strokeWidth={2} />
    </div>
  );
}
