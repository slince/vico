/**
 * 定时任务列表页（模块默认落地页）。
 *
 * 列表只回答三个问题：挂在哪个 Agent 上、下次什么时候跑、上次什么时候跑过。
 * 点击任意一行进入详情，详情里才提供编辑 / 暂停 / 立即运行。
 */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, Plus, RefreshCw, AlertCircle, ChevronRight } from 'lucide-react';

import { api } from '@/api/client';
import { cn } from '@/lib/utils';
import { formatDateTime, formatRelative } from '@/lib/date-format';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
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
  const navigate = useNavigate();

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

      {/* 加载态 */}
      {isLoading && (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full" />)}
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

      {/* 列表：不用外框和行分隔线，靠留白、hover 与状态点建立分组 */}
      {!isLoading && tasks.length > 0 && (
        <div className="overflow-hidden rounded-xl bg-muted/25 p-1">
          <Table>
            <TableHeader className="[&_tr]:border-b [&_tr]:border-border/40">
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-9 min-w-[220px] pl-3 text-xs font-normal text-muted-foreground">
                  {t('columns.name')}
                </TableHead>
                <TableHead className="h-9 text-xs font-normal text-muted-foreground">
                  {t('columns.agent')}
                </TableHead>
                <TableHead className="h-9 text-xs font-normal text-muted-foreground">
                  {t('columns.schedule')}
                </TableHead>
                <TableHead className="h-9 text-xs font-normal text-muted-foreground">
                  {t('columns.nextRun')}
                </TableHead>
                <TableHead className="h-9 text-xs font-normal text-muted-foreground">
                  {t('columns.lastRun')}
                </TableHead>
                <TableHead className="h-9 pr-3 text-right text-xs font-normal text-muted-foreground">
                  {t('columns.status')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.map((task) => {
                const paused = task.status === 'paused';
                return (
                  <TableRow
                    key={task.id}
                    className="group cursor-pointer border-b-0! transition-colors hover:bg-background"
                    onClick={() => navigate(`/tasks/${task.id}`)}
                  >
                    <TableCell className="py-3 pl-3">
                      <Link
                        to={`/tasks/${task.id}`}
                        className={cn(
                          'font-medium hover:underline',
                          paused && 'text-muted-foreground',
                        )}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {task.name}
                      </Link>
                      <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                        {task.prompt}
                      </p>
                    </TableCell>

                    <TableCell className="py-3 text-sm text-muted-foreground">
                      {task.agentName ?? task.agentId}
                    </TableCell>

                    <TableCell className="py-3 text-sm">
                      <span className="text-foreground/90">{describeTaskSchedule(task, t)}</span>
                      <span className="ml-2 font-mono text-[11px] text-muted-foreground/70">
                        {task.cron}
                      </span>
                    </TableCell>

                    <TableCell className="py-3 text-sm">
                      {paused
                        ? <span className="text-muted-foreground">{t('status.pausedHint')}</span>
                        : task.nextRunAt
                          ? (
                            <span title={formatDateTime(task.nextRunAt)}>
                              {formatRelative(new Date(task.nextRunAt))}
                            </span>
                          )
                          : <span className="text-muted-foreground">—</span>}
                    </TableCell>

                    <TableCell className="py-3 text-sm">
                      {task.lastRunAt
                        ? (
                          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                            <span title={formatDateTime(task.lastRunAt)}>
                              {formatRelative(new Date(task.lastRunAt))}
                            </span>
                            {task.lastRunStatus === 'error' && (
                              <AlertCircle className="size-3.5 text-destructive" />
                            )}
                          </span>
                        )
                        : <span className="text-muted-foreground/70">{t('neverRun')}</span>}
                    </TableCell>

                    <TableCell className="py-3 pr-3 text-right">
                      {/* 状态用圆点 + 文字，比色块 badge 更轻，满屏徽标会显得吵 */}
                      <span className="inline-flex items-center gap-1.5 text-xs">
                        <span
                          className={cn(
                            'size-1.5 rounded-full',
                            paused ? 'bg-muted-foreground/40' : 'bg-emerald-500',
                          )}
                        />
                        <span className={paused ? 'text-muted-foreground' : 'text-foreground/80'}>
                          {paused ? t('status.paused') : t('status.active')}
                        </span>
                      </span>
                      <ChevronRight className="ml-1.5 inline size-3.5 text-muted-foreground/0 transition-colors group-hover:text-muted-foreground" />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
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
