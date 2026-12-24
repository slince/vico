/**
 * 定时任务列表页（模块默认落地页）。
 *
 * 列表只回答三个问题：挂在哪个 Agent 上、下次什么时候跑、上次什么时候跑过。
 * 点击任意一张卡片进入详情，详情里才提供编辑 / 暂停 / 立即运行。
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, Bot, CalendarClock, Plus, Repeat, RefreshCw } from 'lucide-react';

import { api } from '@/api/client';
import { cn } from '@/lib/utils';
import { formatDateTime, formatRelative } from '@/lib/date-format';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';

import { TaskFormDialog } from './TaskFormDialog';
import { describeTaskSchedule, type ScheduledTask } from './types';

export default function ScheduledTasksPage() {
  const { t } = useTranslation('scheduled-tasks');

  const [formOpen, setFormOpen] = useState(false);

  const { data, isLoading, isFetching, refetch } = useQuery<ScheduledTask[]>({
    queryKey: ['scheduled-tasks'],
    queryFn: () => api('/scheduled-tasks'),
  });

  const tasks = data ?? [];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* 页头 */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <CalendarClock className="size-6" />
            {t('title')}
          </h1>
          <p className="text-sm text-muted-foreground">{t('description')}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" onClick={() => refetch()} aria-label={t('refresh')}>
            <RefreshCw className={isFetching ? 'size-4 animate-spin' : 'size-4'} />
          </Button>
          <Button onClick={() => setFormOpen(true)}>
            <Plus className="mr-2 size-4" />
            {t('newTask')}
          </Button>
        </div>
      </div>

      {/* 加载态：与真实卡片同尺寸，避免加载完的跳变 */}
      {isLoading && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-40 w-full rounded-xl" />)}
        </div>
      )}

      {/* 空态 */}
      {!isLoading && tasks.length === 0 && (
        <Empty className="py-16">
          <EmptyMedia variant="icon"><CalendarClock /></EmptyMedia>
          <EmptyTitle>{t('empty.title')}</EmptyTitle>
          <EmptyDescription>{t('empty.description')}</EmptyDescription>
          <Button className="mt-4" onClick={() => setFormOpen(true)}>
            <Plus className="mr-2 size-4" />
            {t('newTask')}
          </Button>
        </Empty>
      )}

      {/* 列表：一任务一张小卡片 */}
      {!isLoading && tasks.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {tasks.map((task) => {
            const paused = task.status === 'paused';

            return (
              <Link
                key={task.id}
                to={`/tasks/${task.id}`}
                className="group flex flex-col gap-3 rounded-xl bg-muted/25 p-3.5 transition-colors hover:bg-muted/45"
              >
                {/* 标题 + 状态 */}
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p
                      className={cn(
                        'truncate text-sm font-medium',
                        paused ? 'text-muted-foreground' : 'text-foreground',
                      )}
                    >
                      {task.name}
                    </p>
                    <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                      {task.prompt}
                    </p>
                  </div>

                  <span className="mt-0.5 inline-flex shrink-0 items-center gap-1.5 text-[11px]">
                    <span
                      className={cn(
                        'size-1.5 rounded-full',
                        paused ? 'bg-muted-foreground/40' : 'bg-emerald-500',
                      )}
                    />
                    <span className={paused ? 'text-muted-foreground' : 'text-foreground/70'}>
                      {paused ? t('status.paused') : t('status.active')}
                    </span>
                  </span>
                </div>

                {/* Agent + 运行时机 */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Bot className="size-3" />
                    <span className="max-w-32 truncate">{task.agentName ?? task.agentId}</span>
                  </span>
                  <span className="text-muted-foreground/40">·</span>
                  <span className="inline-flex items-center gap-1">
                    <Repeat className="size-3" />
                    {describeTaskSchedule(task, t)}
                  </span>
                  <span className="font-mono text-[10px] text-muted-foreground/60">
                    {task.cron}
                  </span>
                </div>

                {/* 下次 / 上次：mt-auto 贴底，卡片等高时两列始终齐平 */}
                <div className="mt-auto grid grid-cols-2 gap-3">
                  <div className="min-w-0">
                    <p className="text-[10px] text-muted-foreground/70">{t('columns.nextRun')}</p>
                    <p className="mt-0.5 truncate text-xs">
                      {paused
                        ? <span className="text-muted-foreground">{t('status.pausedHint')}</span>
                        : task.nextRunAt
                          ? (
                            <span title={formatDateTime(task.nextRunAt)}>
                              {formatRelative(new Date(task.nextRunAt))}
                            </span>
                          )
                          : <span className="text-muted-foreground">—</span>}
                    </p>
                  </div>

                  <div className="min-w-0">
                    <p className="text-[10px] text-muted-foreground/70">{t('columns.lastRun')}</p>
                    <p className="mt-0.5 flex items-center gap-1 truncate text-xs">
                      {task.lastRunAt
                        ? (
                          <>
                            <span
                              className="text-muted-foreground"
                              title={formatDateTime(task.lastRunAt)}
                            >
                              {formatRelative(new Date(task.lastRunAt))}
                            </span>
                            {task.lastRunStatus === 'error' && (
                              <AlertCircle className="size-3 shrink-0 text-destructive" />
                            )}
                          </>
                        )
                        : <span className="text-muted-foreground/70">{t('neverRun')}</span>}
                    </p>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}

      <TaskFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        onSaved={() => { void refetch(); }}
      />
    </div>
  );
}
