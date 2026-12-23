import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';

import {
  AGENT_AVATAR_COLORS,
  AGENT_AVATAR_ICONS,
  AgentAvatar,
  DEFAULT_AVATAR_COLOR,
  DEFAULT_AVATAR_ICON,
} from '@/components/agent-avatar';
import {cn} from '@/lib/utils';

export interface AgentAvatarDraft {
  /** 图标 key，对应 AGENT_AVATAR_ICONS */
  icon: string;
  /** 底色 key，对应 AGENT_AVATAR_COLORS */
  color: string;
}

interface AgentAvatarPickerProps {
  icon?: string | null;
  color?: string | null;
  disabled?: boolean;
  /** 顶部大预览 — 快速换头像的弹窗里开启，设置面板内关闭以省纵向空间 */
  preview?: boolean;
  /** 草稿变化时回调；父级可即时提交，也可暂存到「保存」时一次性提交 */
  onChange: (draft: AgentAvatarDraft) => void;
}

/**
 * Agent 头像选择器 — 图标网格 + 配色网格，头部点击头像的弹窗与完整设置面板共用。
 *
 * 内部维护草稿，点击后立刻高亮（不等服务端回填）；服务端值变化时自动对齐草稿，
 * 保证保存成功或外部刷新后显示的是真实值。
 */
export function AgentAvatarPicker({
  icon,
  color,
  disabled,
  preview = true,
  onChange,
}: AgentAvatarPickerProps) {
  const {t} = useTranslation('agents');
  const [draft, setDraft] = useState<AgentAvatarDraft>({
    icon: icon || DEFAULT_AVATAR_ICON,
    color: color || DEFAULT_AVATAR_COLOR,
  });

  // 服务端值变化（保存成功 / 切换 Agent）时对齐草稿，避免草稿长期漂移
  useEffect(() => {
    setDraft({
      icon: icon || DEFAULT_AVATAR_ICON,
      color: color || DEFAULT_AVATAR_COLOR,
    });
  }, [icon, color]);

  const update = (next: Partial<AgentAvatarDraft>) => {
    const merged = {...draft, ...next};
    setDraft(merged);
    onChange(merged);
  };

  return (
    <div className="space-y-2">
      {preview && (
        <div className="flex justify-center py-1">
          <AgentAvatar icon={draft.icon} color={draft.color} className="size-14" />
        </div>
      )}

      {/* 图标 */}
      <div className="flex flex-wrap gap-1.5">
        {Object.keys(AGENT_AVATAR_ICONS).map((key) => (
          <button
            key={key}
            type="button"
            title={t(`avatar.icons.${key}`)}
            disabled={disabled}
            onClick={() => update({icon: key})}
            className={cn(
              'rounded-full ring-offset-2 ring-offset-background transition',
              draft.icon === key ? 'ring-2 ring-primary' : 'hover:opacity-80',
              disabled && 'cursor-default',
            )}
          >
            <AgentAvatar icon={key} color={draft.color} className="size-7" />
          </button>
        ))}
      </div>

      {/* 配色 */}
      <div className="flex flex-wrap gap-1.5">
        {Object.keys(AGENT_AVATAR_COLORS).map((key) => (
          <button
            key={key}
            type="button"
            title={t(`avatar.colors.${key}`)}
            disabled={disabled}
            onClick={() => update({color: key})}
            className={cn(
              'rounded-full ring-offset-2 ring-offset-background transition',
              draft.color === key ? 'ring-2 ring-primary' : 'hover:opacity-80',
              disabled && 'cursor-default',
            )}
          >
            <AgentAvatar icon={draft.icon} color={key} className="size-5" />
          </button>
        ))}
      </div>
    </div>
  );
}
