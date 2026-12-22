import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from '@/api/client';
import { DEFAULT_AVATAR_COLOR, DEFAULT_AVATAR_ICON } from '@/components/agent-avatar';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

import { AgentFormFields } from './AgentFormFields';

export interface EditableAgent {
  id: string;
  name: string;
  avatar_icon?: string;
  avatar_color?: string;
  system_prompt?: string;
  /** 归属用户 id；null/缺省 = 系统全局 Agent */
  owner_id?: string | null;
  /** 是否共享（1=共享，0=私有） */
  is_shared: number;
  /** 当前用户是否为归属人 */
  is_owner?: boolean;
}

interface AgentEditDialogProps {
  agent: EditableAgent | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Agent 编辑弹窗 — 表单项与「创建 Agent」共用 `AgentFormFields`：头像、名称、提示词。
 *
 * 侧边栏列表项 hover 编辑图标与 Agent 列表页共用。列表接口不保证带全量字段，
 * 打开时按 id 拉一次详情补齐提示词；用户已开始编辑时不回灌，避免覆盖输入。
 */
export default function AgentEditDialog({ agent, open, onOpenChange }: AgentEditDialogProps) {
  const { t } = useTranslation('agents');
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [icon, setIcon] = useState(DEFAULT_AVATAR_ICON);
  const [color, setColor] = useState(DEFAULT_AVATAR_COLOR);
  const [shared, setShared] = useState(false);

  // 用户是否已改动提示词：改动后不再被详情回灌覆盖
  const promptTouchedRef = useRef(false);

  // 系统全局 Agent（owner_id 为空）不展示「共享」开关，仅 admin 可改
  const isSystemAgent = agent?.owner_id == null;

  // 每次打开时用水合后的 Agent 值重置表单，避免上次编辑残留
  useEffect(() => {
    if (open && agent) {
      setName(agent.name);
      setPrompt(agent.system_prompt ?? '');
      setIcon(agent.avatar_icon || DEFAULT_AVATAR_ICON);
      setColor(agent.avatar_color || DEFAULT_AVATAR_COLOR);
      setShared(agent.is_shared === 1);
      promptTouchedRef.current = false;
    }
  }, [open, agent]);

  // 打开时补全详情（提示词可能在列表接口里缺失）
  const { data: detail } = useQuery<{
    system_prompt?: string;
    is_shared?: number;
    owner_id?: string | null;
  }>({
    queryKey: ['agent', agent?.id, 'edit'],
    queryFn: () => api(`/agents/${agent?.id}`),
    enabled: open && !!agent?.id,
    staleTime: 0,
  });

  useEffect(() => {
    if (!open || !detail) return;
    if (!promptTouchedRef.current) setPrompt(detail.system_prompt ?? '');
    if (detail.is_shared !== undefined) setShared(detail.is_shared === 1);
  }, [open, detail]);

  const { mutate, isPending, error, reset } = useMutation({
    mutationFn: () =>
      api(`/agents/${agent?.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: name.trim(),
          system_prompt: prompt.trim(),
          avatar_icon: icon,
          avatar_color: color,
          ...(isSystemAgent ? {} : { is_shared: shared }),
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      queryClient.invalidateQueries({ queryKey: ['agent', agent?.id] });
      onOpenChange(false);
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
          <DialogTitle>{t('editDialog.title')}</DialogTitle>
          <DialogDescription>{t('editDialog.description')}</DialogDescription>
        </DialogHeader>

        <AgentFormFields
          name={name}
          onNameChange={setName}
          prompt={prompt}
          onPromptChange={(value) => {
            promptTouchedRef.current = true;
            setPrompt(value);
          }}
          icon={icon}
          onIconChange={setIcon}
          color={color}
          onColorChange={setColor}
          nameId="agent-name"
          promptId="agent-prompt"
          onNameEnter={submit}
        />

        {!isSystemAgent && (
          <Label className="flex items-center gap-2 text-sm cursor-pointer">
            <Checkbox
              checked={shared}
              onCheckedChange={(checked) => setShared(checked === true)}
            />
            <span>{t('sharedToMembers')}</span>
          </Label>
        )}

        {error && <p className="text-sm text-destructive">{error.message}</p>}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common:cancel')}
          </Button>
          <Button disabled={invalid || isPending} onClick={submit}>
            {t('common:save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}