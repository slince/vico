import type {ReactNode} from 'react';
import {useMemo, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {useNavigate} from 'react-router-dom';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {ArrowUpRight} from 'lucide-react';

import {api} from '@/api/client';
import {useAuth} from '@/hooks/use-auth';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {cn} from '@/lib/utils';

/**
 * 服务端解析出的模型信息（`GET /v1/agents` 的 `llm` 字段）。
 *
 * 只有 `model_id` 非空**且**对应 model_configs 记录存在时才会返回，
 * 因此「缺失」就等价于「该 Agent 没有可用的对话模型」。
 */
export interface AgentLlmInfo {
  provider: string;
  model: string;
  context_window: number | null;
  max_output_tokens: number | null;
}

/** 该 Agent 是否绑定了可用的对话模型 */
export function hasUsableModel(agent: {llm?: AgentLlmInfo | null}): boolean {
  return Boolean(agent.llm);
}

interface ChatModelItem {
  id: string;
  provider: string;
  model_name: string;
  model_type: string;
}

/**
 * 「未绑定模型」角标 — 折叠态头像带用。
 *
 * 挂在头像右下角，避让运行指示灯（它占右上角）。
 */
export function AgentModelBadge() {
  const {t} = useTranslation('sidebar');
  return (
    <span
      aria-hidden
      title={t('agentNoModel')}
      className="bg-sidebar absolute -right-0.5 -bottom-0.5 flex size-3 items-center justify-center rounded-full"
    >
      <span className="size-2 rounded-full bg-amber-500" />
    </span>
  );
}

interface AgentModelPickerProps {
  agentId: string;
  agentName: string;
  /** 当前用户是否为该 Agent 归属人（非 admin 时决定能否改模型） */
  isOwner?: boolean;
  children: ReactNode;
  /** 保存成功后回调（如关闭外层浮层） */
  onPicked?: () => void;
}

/**
 * 未绑定模型 Agent 的修复浮层。
 *
 * 三种形态：
 * - 有写权限且有可选对话模型 → 列出模型，点选即 `PATCH /agents/:id`；
 * - 有写权限但环境里一个对话模型都没有 → 引导去设置页添加模型；
 * - 无写权限（共享 Agent 的非 owner） → 只说明原因，不提供修改入口。
 */
export function AgentModelPicker({agentId, agentName, isOwner, children, onPicked}: AgentModelPickerProps) {
  const {t} = useTranslation('sidebar');
  const {user} = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);

  const canWrite = (user as {role?: string} | null)?.role === 'admin' || isOwner === true;

  // 浮层打开时才拉模型列表，避免侧边栏渲染就给每个 Agent 挂一次请求
  const {data: models, isLoading} = useQuery<ChatModelItem[]>({
    queryKey: ['models'],
    queryFn: () => api('/models'),
    staleTime: 60_000,
    enabled: open,
  });
  const chatModels = useMemo(
    () => (models ?? []).filter((m) => m.model_type === 'chat'),
    [models],
  );

  const patch = useMutation({
    mutationFn: (modelId: string) =>
      api(`/agents/${agentId}`, {method: 'PATCH', body: JSON.stringify({model_id: modelId})}),
    onSuccess: () => {
      queryClient.invalidateQueries({queryKey: ['agents']});
      queryClient.invalidateQueries({queryKey: ['agent', agentId]});
      setOpen(false);
      onPicked?.();
    },
  });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent side="right" align="start" sideOffset={8} className="w-64 p-0">
        <div className="p-3">
          <p className="text-sm font-medium">{t('agentNoModelTitle')}</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            {t('agentNoModelDesc', {name: agentName})}
          </p>
        </div>
        <div className="h-px bg-border" />

        {!canWrite ? (
          <p className="p-3 text-xs leading-5 text-muted-foreground">
            {t('agentNoModelNoPermission')}
          </p>
        ) : isLoading ? (
          <p className="p-3 text-xs text-muted-foreground">{t('agentNoModelLoading')}</p>
        ) : chatModels.length === 0 ? (
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              navigate('/settings?section=models');
            }}
            className="flex w-full items-center gap-2 rounded-b-lg px-3 py-2.5 text-left text-xs text-primary hover:bg-muted"
          >
            <ArrowUpRight className="size-3.5 shrink-0" />
            {t('agentConfigureModels')}
          </button>
        ) : (
          <div className="aui-thin-scrollbar max-h-64 overflow-y-auto p-1">
            <p className="px-2 py-1.5 text-[11px] uppercase tracking-wide text-muted-foreground">
              {t('agentPickModel')}
            </p>
            {chatModels.map((m) => (
              <button
                key={m.id}
                type="button"
                disabled={patch.isPending}
                onClick={() => patch.mutate(m.id)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted',
                  patch.isPending && 'opacity-60',
                )}
              >
                <span className="truncate">
                  {m.provider} / {m.model_name}
                </span>
              </button>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
