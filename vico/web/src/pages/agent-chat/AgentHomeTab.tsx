import {useMemo, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {useNavigate} from 'react-router-dom';
import {useQuery} from '@tanstack/react-query';
import {CalendarClock, MoreHorizontal, Settings, Trash2} from 'lucide-react';

import {api} from '@/api/client';
import {useAuth} from '@/hooks/use-auth';
import {AgentAvatar} from '@/components/agent-avatar';
import {Button} from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {formatRelative} from '@/lib/date-format';
import type {ScheduledTask} from '@/pages/scheduled-tasks/types';

import type {PanelAgent} from './AgentSettingsPanel';
import {AgentCardsSection} from './cards/AgentCardsSection';

interface AgentHomeTabProps {
  agent: PanelAgent;
  /** 最近一次会话标题 — 作为头部副标题 */
  subtitle?: string;
  onEdit: () => void;
}

/**
 * Agent 侧边栏「首页」页签。
 *
 * 顶部是 Agent 基础信息（头像 / 名称 / 最近动态）与齿轮入口，下方展示事项空态
 * 和该 Agent 关联的自动化任务，整体对应「这个 Agent 现在在做什么」。
 */
export function AgentHomeTab({agent, subtitle, onEdit}: AgentHomeTabProps) {
  const {t} = useTranslation('agents');
  const {user} = useAuth();
  const navigate = useNavigate();
  const [deleteOpen, setDeleteOpen] = useState(false);
  // 可写：admin 管所有，私有 Agent 仅归属人；系统全局仅 admin
  const canWrite = (user as {role?: string} | null)?.role === 'admin' || agent.is_owner === true;

  const {data: tasks} = useQuery<ScheduledTask[]>({
    queryKey: ['scheduled-tasks'],
    queryFn: () => api('/scheduled-tasks'),
    staleTime: 30_000,
  });
  const agentTasks = (tasks ?? []).filter((task) => task.agentId === agent.id);
  // 稳定引用：避免每次渲染都给卡片区传新数组
  const cards = useMemo(() => agent.cards ?? [], [agent.cards]);

  const removeAgent = async () => {
    await api(`/agents/${agent.id}`, {method: 'DELETE'});
    navigate('/chat');
  };

  return (
    <div className="flex h-full flex-col">
      {/* 头部 — Agent 基础信息 + 齿轮 / 更多 */}
      <div className="shrink-0 border-b px-3 py-2.5">
        <div className="flex items-start gap-2.5">
          <AgentAvatar
            icon={agent.avatar_icon}
            color={agent.avatar_color}
            name={agent.name}
            className="size-10"
          />
          <div className="min-w-0 flex-1 pt-0.5">
            <p className="truncate text-sm font-semibold leading-5">{agent.name}</p>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">
              {subtitle || t('panel.noActivity')}
            </p>
          </div>
          <div className="flex shrink-0 items-center">
            {canWrite && (
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                title={t('config')}
                onClick={onEdit}
              >
                <Settings className="size-4" />
              </Button>
            )}
            {canWrite && agent.is_default !== 1 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-7">
                    <MoreHorizontal className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44">
                  <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}>
                    <Trash2 className="size-4" />
                    {t('panel.deleteAgent')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {/* 自定义卡片区 — 按注册表渲染，可增删与拖拽排序 */}
        <AgentCardsSection agentId={agent.id} initialCards={cards} readOnly={!canWrite} />

        {/* 自动化 — 该 Agent 关联的定时任务 */}
        {agentTasks.length > 0 && (
          <div className="mt-2 rounded-xl border p-2.5">
            <p className="flex items-center gap-1.5 px-1 pb-1.5 text-xs font-medium text-muted-foreground">
              <CalendarClock className="size-3.5" />
              {t('panel.automation')}
            </p>
            <div className="space-y-0.5">
              {agentTasks.map((task) => (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => navigate(`/tasks/${task.id}`)}
                  className="flex w-full items-center gap-2 rounded-md px-1 py-1.5 text-left text-xs hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <span className="min-w-0 flex-1 truncate">{task.name}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {task.nextRunAt ? formatRelative(new Date(task.nextRunAt)) : t('panel.paused')}
                  </span>
                </button>
              ))}
            </div>
            <p className="px-1 pt-1.5 text-[11px] leading-4 text-muted-foreground">
              {t('panel.automationHint', {name: agent.name})}
            </p>
          </div>
        )}
      </div>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('confirmDeleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('confirmDeleteDesc', {name: agent.name})}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => setDeleteOpen(false)}>
              {t('common:cancel')}
            </Button>
            <Button variant="destructive" onClick={removeAgent}>
              {t('common:confirmDelete')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}