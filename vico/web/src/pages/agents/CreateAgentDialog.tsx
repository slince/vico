import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { api } from '@/api/client';
import { DEFAULT_AVATAR_COLOR, DEFAULT_AVATAR_ICON } from '@/components/agent-avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

import { AgentFormFields } from './AgentFormFields';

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
 * 表单项由 `AgentFormFields` 提供，与「编辑 Agent」弹窗共用同一套字段与布局。
 * 侧边栏「Agent」菜单 hover 的 + 与 Agent 列表页的「创建 Agent」共用。
 */
export default function CreateAgentDialog({ open, onOpenChange, onCreated }: CreateAgentDialogProps) {
  const { t } = useTranslation('agents');
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [icon, setIcon] = useState(DEFAULT_AVATAR_ICON);
  const [color, setColor] = useState(DEFAULT_AVATAR_COLOR);

  // 每次打开重置表单，避免上次输入残留
  useEffect(() => {
    if (open) {
      setName('');
      setPrompt('');
      setIcon(DEFAULT_AVATAR_ICON);
      setColor(DEFAULT_AVATAR_COLOR);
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
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('createDialogTitle')}</DialogTitle>
          <DialogDescription>{t('createDialogDesc')}</DialogDescription>
        </DialogHeader>

        <AgentFormFields
          name={name}
          onNameChange={setName}
          prompt={prompt}
          onPromptChange={setPrompt}
          icon={icon}
          onIconChange={setIcon}
          color={color}
          onColorChange={setColor}
          nameId="new-agent-name"
          promptId="new-agent-prompt"
          nameLabel={t('createDialogNameLabel')}
          namePlaceholder={t('createDialogNamePlaceholder')}
          autoFocusName
          onNameEnter={submit}
        />

        {error && <p className="text-sm text-destructive">{error.message}</p>}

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