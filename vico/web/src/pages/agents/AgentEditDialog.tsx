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
import { cn } from '@/lib/utils';

export interface EditableAgent {
  id: string;
  name: string;
  avatar_icon?: string;
  avatar_color?: string;
}

interface AgentEditDialogProps {
  agent: EditableAgent | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Agent 编辑弹窗 — 名称 + 内置图标 + 底色。
 * 侧边栏列表项 hover 编辑图标与 Agent 列表页共用。
 */
export default function AgentEditDialog({ agent, open, onOpenChange }: AgentEditDialogProps) {
  const { t } = useTranslation('agents');
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [icon, setIcon] = useState(DEFAULT_AVATAR_ICON);
  const [color, setColor] = useState(DEFAULT_AVATAR_COLOR);

  // 每次打开时用水合后的 Agent 值重置表单，避免上次编辑残留
  useEffect(() => {
    if (open && agent) {
      setName(agent.name);
      setIcon(agent.avatar_icon || DEFAULT_AVATAR_ICON);
      setColor(agent.avatar_color || DEFAULT_AVATAR_COLOR);
    }
  }, [open, agent]);

  const { mutate, isPending, error } = useMutation({
    mutationFn: () =>
      api(`/agents/${agent?.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: name.trim(), avatar_icon: icon, avatar_color: color }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      queryClient.invalidateQueries({ queryKey: ['agent', agent?.id] });
      onOpenChange(false);
    },
  });

  const trimmed = name.trim();
  const invalid = trimmed.length === 0 || trimmed.length > 64;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('editDialog.title')}</DialogTitle>
          <DialogDescription>{t('editDialog.description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <div className="flex items-center gap-3">
            <AgentAvatar icon={icon} color={color} name={trimmed} className="size-12" />
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="agent-name">{t('editDialog.name')}</Label>
              <Input
                id="agent-name"
                value={name}
                maxLength={64}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !invalid && !isPending) mutate();
                }}
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label>{t('editDialog.icon')}</Label>
            <div className="flex flex-wrap gap-2">
              {Object.keys(AGENT_AVATAR_ICONS).map((key) => (
                <button
                  key={key}
                  type="button"
                  title={t(`avatar.icons.${key}`)}
                  onClick={() => setIcon(key)}
                  className={cn(
                    'rounded-md p-1 ring-offset-2 ring-offset-background transition',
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
            <div className="flex flex-wrap gap-2">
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

          {error && <p className="text-sm text-destructive">{error.message}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common:cancel')}
          </Button>
          <Button disabled={invalid || isPending} onClick={() => mutate()}>
            {t('common:save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
