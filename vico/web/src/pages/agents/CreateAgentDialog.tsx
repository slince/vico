import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { api } from '@/api/client';
import {
  AGENT_AVATAR_COLORS,
  AGENT_AVATAR_ICONS,
  AgentAvatar,
  DEFAULT_AVATAR_COLOR,
  DEFAULT_AVATAR_ICON,
} from '@/components/agent-avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

export interface CreatedAgent {
  id: string;
  name: string;
  avatar_icon?: string;
  avatar_color?: string;
  system_prompt?: string;
}

interface CreateAgentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 创建成功回调 — 侧边栏用它跳转到新 Agent 的对话页 */
  onCreated?: (agent: CreatedAgent) => void;
}

/**
 * 创建 Agent 弹窗 — 头像（图标 + 底色）、名称、提示词。
 *
 * 侧边栏「Agent」菜单 hover 的 + 与 Agent 列表页的「创建 Agent」共用。
 */
export default function CreateAgentDialog({ open, onOpenChange, onCreated }: CreateAgentDialogProps) {
  const { t } = useTranslation('agents');
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [icon, setIcon] = useState(DEFAULT_AVATAR_ICON);
  const [color, setColor] = useState(DEFAULT_AVATAR_COLOR);
  const [avatarOpen, setAvatarOpen] = useState(false);

  // 每次打开重置表单，避免上次输入残留
  useEffect(() => {
    if (open) {
      setName('');
      setPrompt('');
      setIcon(DEFAULT_AVATAR_ICON);
      setColor(DEFAULT_AVATAR_COLOR);
      setAvatarOpen(false);
    }
  }, [open]);

  const { mutate, isPending, error, reset } = useMutation({
    mutationFn: () =>
      api<CreatedAgent>('/agents', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          system_prompt: prompt.trim(),
          avatar_icon: icon,
          avatar_color: color,
        }),
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      onOpenChange(false);
      onCreated?.(created);
    },
  });

  const trimmed = name.trim();
  const invalid = trimmed.length === 0 || trimmed.length > 64;

  const submit = () => {
    if (invalid || isPending) return;
    mutate();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('createDialogTitle')}</DialogTitle>
          <DialogDescription>{t('createDialogDesc')}</DialogDescription>
        </DialogHeader>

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
                  <AgentAvatar icon={icon} color={color} name={trimmed} className="size-12" />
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
                        onClick={() => setIcon(key)}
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
                        onClick={() => setColor(key)}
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
              <Label htmlFor="new-agent-name">{t('createDialogNameLabel')}</Label>
              <Input
                id="new-agent-name"
                autoFocus
                value={name}
                maxLength={64}
                placeholder={t('createDialogNamePlaceholder')}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submit();
                }}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="new-agent-prompt">{t('createDialogPromptLabel')}</Label>
            <Textarea
              id="new-agent-prompt"
              value={prompt}
              rows={8}
              placeholder={t('createDialogPromptPlaceholder')}
              onChange={(e) => setPrompt(e.target.value)}
              className="resize-y"
            />
          </div>

          {error && <p className="text-sm text-destructive">{error.message}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common:cancel')}
          </Button>
          <Button disabled={invalid || isPending} onClick={submit}>
            {isPending ? t('common:creating') : t('common:create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
