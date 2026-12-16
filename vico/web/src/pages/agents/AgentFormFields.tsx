import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  AGENT_AVATAR_COLORS,
  AGENT_AVATAR_ICONS,
  AgentAvatar,
} from '@/components/agent-avatar';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

/**
 * Agent 基础表单项 — 头像（图标 + 底色）、名称、提示词。
 *
 * 「创建 Agent」与「编辑 Agent」两个弹窗共用，保证字段与布局一致。
 * 组件本身无状态提交逻辑：值是受控的，提交按钮与 mutation 由调用方持有。
 */
export interface AgentFormFieldsProps {
  name: string;
  onNameChange: (value: string) => void;
  prompt: string;
  onPromptChange: (value: string) => void;
  icon: string;
  onIconChange: (key: string) => void;
  color: string;
  onColorChange: (key: string) => void;
  /** 名称输入框 id — 供 Label 关联 */
  nameId: string;
  /** 提示词输入框 id — 供 Label 关联 */
  promptId: string;
  /** 名称标签文案 — 默认「名称」，创建弹窗用「Agent 名称」 */
  nameLabel?: string;
  /** 名称占位符 */
  namePlaceholder?: string;
  /** 打开时聚焦名称输入框 */
  autoFocusName?: boolean;
  /** 名称输入框回车回调 */
  onNameEnter?: () => void;
}

export function AgentFormFields({
  name,
  onNameChange,
  prompt,
  onPromptChange,
  icon,
  onIconChange,
  color,
  onColorChange,
  nameId,
  promptId,
  nameLabel,
  namePlaceholder,
  autoFocusName = false,
  onNameEnter,
}: AgentFormFieldsProps) {
  const { t } = useTranslation('agents');
  // 头像弹层开关属于纯展示态，留在组件内部
  const [avatarOpen, setAvatarOpen] = useState(false);

  return (
    <div className="space-y-5">
      {/* 头像 + 名称：点左侧头像切换图标与配色 */}
      <div className="flex items-start gap-3">
        <Popover open={avatarOpen} onOpenChange={setAvatarOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              title={t('createDialogAvatar')}
              className="rounded-full ring-offset-2 ring-offset-background transition hover:ring-2 hover:ring-primary/50"
            >
              <AgentAvatar icon={icon} color={color} name={name.trim()} className="size-12" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 space-y-4">
            <div className="space-y-2">
              <Label>{t('editDialog.icon')}</Label>
              <div className="flex flex-wrap gap-1.5">
                {Object.keys(AGENT_AVATAR_ICONS).map((key) => (
                  <button
                    key={key}
                    type="button"
                    title={t(`avatar.icons.${key}`)}
                    onClick={() => onIconChange(key)}
                    className={cn(
                      'rounded-md p-0.5 ring-offset-2 ring-offset-background transition',
                      icon === key ? 'ring-2 ring-primary' : 'hover:bg-muted',
                    )}
                  >
                    <AgentAvatar icon={key} color={color} className="size-8" />
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <Label>{t('editDialog.color')}</Label>
              <div className="flex flex-wrap gap-1.5">
                {Object.keys(AGENT_AVATAR_COLORS).map((key) => (
                  <button
                    key={key}
                    type="button"
                    title={t(`avatar.colors.${key}`)}
                    onClick={() => onColorChange(key)}
                    className={cn(
                      'rounded-full ring-offset-2 ring-offset-background transition',
                      color === key ? 'ring-2 ring-primary' : 'hover:opacity-80',
                    )}
                  >
                    <AgentAvatar icon={icon} color={key} className="size-8" />
                  </button>
                ))}
              </div>
            </div>
          </PopoverContent>
        </Popover>

        <div className="flex-1 space-y-1.5">
          <Label htmlFor={nameId}>{nameLabel ?? t('editDialog.name')}</Label>
          <Input
            id={nameId}
            autoFocus={autoFocusName}
            value={name}
            maxLength={64}
            placeholder={namePlaceholder}
            onChange={(e) => onNameChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onNameEnter?.();
            }}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={promptId}>{t('createDialogPromptLabel')}</Label>
        <Textarea
          id={promptId}
          value={prompt}
          rows={8}
          placeholder={t('createDialogPromptPlaceholder')}
          onChange={(e) => onPromptChange(e.target.value)}
          // field-sizing-content 会让高度随内容无限增长，这里封顶后内部滚动，避免把弹窗撑高
          className="max-h-56 resize-y overflow-y-auto"
        />
      </div>
    </div>
  );
}