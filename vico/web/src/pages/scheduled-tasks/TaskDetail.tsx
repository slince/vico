/**
 * 定时任务详情页。
 *
 * 顶部三个操作：编辑 / 暂停·恢复 / 立即运行；暂停态下不出现「立即运行」，
 * 因为暂停意味着「不要再自动跑」，此时手动触发容易误解状态，隐藏更安全。
 */
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  CalendarClock,
  Loader2,
  Pause,
  Pencil,
  Play,
  PlayCircle,
  AlertCircle,
  CheckCircle2,
  Trash2,
} from 'lucide-react';

import { api } from '@/api/client';
import { formatDateTime, formatRelative } from '@/lib/date-format';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

import { TaskFormDialog } from './TaskFormDialog';
import { describeTaskSchedule, type ScheduledTask } from './types';

export default function TaskDetailPage() {
  const { t } = useTranslation(['scheduled-tasks', 'assistant']);
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [formOpen, setFormOpen] = useState(false);
  const [busy, setBusy] = useState<'pause' | 'resume' | 'run' | 'delete' | null>(null);
  // 删除是二级确认：先弹确认框，确认后才真正调接口
  const [deleteOpen, setDeleteOpen] = useState(false);

  const { data: task, isLoading, error, refetch } = useQuery<ScheduledTask>({
    queryKey: ['scheduled-tasks', id],
    queryFn: () => api(`/scheduled-tasks/${id}`),
    enabled: !!id,
  });

  /** 刷新详情与列表缓存（状态或运行结果变化后两边都要同步） */
  async function refreshAll() {
    await Promise.all([
      refetch(),
      queryClient.invalidateQueries({ queryKey: ['scheduled-tasks'] }),
    ]);
  }

  async function togglePause() {
    if (!task) return;
    const action = task.status === 'paused' ? 'resume' : 'pause';
    setBusy(action);
    try {
      await api(`/scheduled-tasks/${task.id}/${action}`, { method: 'POST' });
      await refreshAll();
      toast.success(action === 'pause' ? t('detail.paused') : t('detail.resumed'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function runNow() {
    if (!task) return;
    setBusy('run');
    try {
      const result = await api<{ ok: boolean; threadId: string | null; error: string | null }>(
        `/scheduled-tasks/${task.id}/run`,
        { method: 'POST' },
      );
      await refreshAll();
      if (result.ok) {
        toast.success(t('detail.runSuccess'), {
          action: result.threadId
            ? {
              label: t('detail.openThread'),
              onClick: () => navigate(`/chat/${result.threadId}`),
            }
            : undefined,
        });
      } else {
        toast.error(result.error ?? t('detail.runFailed'));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleDelete() {
    if (!task) return;
    setBusy('delete');
    try {
      await api(`/scheduled-tasks/${task.id}`, { method: 'DELETE' });
      await queryClient.invalidateQueries({ queryKey: ['scheduled-tasks'] });
      toast.success(t('delete.success'));
      setDeleteOpen(false);
      navigate('/tasks');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  if (isLoading) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (error || !task) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <Button variant="ghost" size="sm" onClick={() => navigate('/tasks')}>
          <ArrowLeft className="mr-2 size-4" />{t('detail.back')}
        </Button>
        <p className="text-sm text-muted-foreground">{t('detail.notFound')}</p>
      </div>
    );
  }

  const paused = task.status === 'paused';

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      {/* 顶部：返回 + 标题 + 三个操作 */}
      <div className="space-y-4">
        <Button variant="ghost" size="sm" className="-ml-2" onClick={() => navigate('/tasks')}>
          <ArrowLeft className="mr-2 size-4" />{t('detail.back')}
        </Button>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
              <CalendarClock className="size-6" />
              {task.name}
              <Badge variant={paused ? 'secondary' : 'default'} className="ml-1">
                {paused ? t('status.paused') : t('status.active')}
              </Badge>
            </h1>
            <p className="text-sm text-muted-foreground">
              {t('detail.agentLabel')}：{task.agentName ?? task.agentId}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => setFormOpen(true)}>
              <Pencil className="mr-2 size-4" />{t('detail.edit')}
            </Button>

            <Button variant="outline" onClick={togglePause} disabled={busy !== null}>
              {busy === 'pause' || busy === 'resume'
                ? <Loader2 className="mr-2 size-4 animate-spin" />
                : paused
                  ? <Play className="mr-2 size-4" />
                  : <Pause className="mr-2 size-4" />}
              {paused ? t('detail.resume') : t('detail.pause')}
            </Button>

            {/* 暂停态不提供立即运行 */}
            {!paused && (
              <Button onClick={runNow} disabled={busy !== null}>
                {busy === 'run'
                  ? <Loader2 className="mr-2 size-4 animate-spin" />
                  : <PlayCircle className="mr-2 size-4" />}
                {busy === 'run' ? t('detail.running') : t('detail.runNow')}
              </Button>
            )}

            <Button
              variant="ghost"
              className="text-destructive hover:text-destructive"
              onClick={() => setDeleteOpen(true)}
              disabled={busy !== null}
            >
              <Trash2 className="mr-2 size-4" />{t('delete.action')}
            </Button>
          </div>
        </div>
      </div>

      {/* 运行信息 */}
      <Card>
        <CardHeader><CardTitle className="text-base">{t('detail.scheduleTitle')}</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <InfoRow label={t('detail.scheduleLabel')} value={describeTaskSchedule(task, t)} />
            <InfoRow
              label={t('detail.cronLabel')}
              value={<span className="font-mono text-sm">{task.cron}</span>}
            />
            <InfoRow
              label={t('detail.nextRunLabel')}
              value={paused
                ? <span className="text-muted-foreground">{t('status.pausedHint')}</span>
                : task.nextRunAt
                  ? `${formatDateTime(task.nextRunAt)}（${formatRelative(new Date(task.nextRunAt))}）`
                  : '—'}
            />
            <InfoRow
              label={t('detail.lastRunLabel')}
              value={task.lastRunAt
                ? `${formatDateTime(task.lastRunAt)}（${formatRelative(new Date(task.lastRunAt))}）`
                : t('neverRun')}
            />
            <InfoRow
              label={t('detail.lastResultLabel')}
              value={task.lastRunStatus === 'error'
                ? (
                  <span className="inline-flex items-center gap-1.5 text-destructive">
                    <AlertCircle className="size-3.5" />
                    {task.lastRunError ?? t('detail.runFailed')}
                  </span>
                )
                : task.lastRunStatus === 'success'
                  ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-500">
                      <CheckCircle2 className="size-3.5" />{t('detail.success')}
                    </span>
                  )
                  : <span className="text-muted-foreground">—</span>}
            />
            <InfoRow label={t('detail.timezoneLabel')} value={task.timezone} />
            <InfoRow label={t('detail.runCountLabel')} value={String(task.runCount)} />
            <InfoRow
              label={t('detail.deliveryLabel')}
              value={task.delivery.mode === 'new-thread'
                ? t('delivery.newThread')
                : (
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    {t('delivery.existingThread')}
                    {task.delivery.threadId && (
                      <Link
                        to={`/chat/${task.delivery.threadId}`}
                        className="text-primary hover:underline"
                      >
                        {t('detail.viewThread')}
                      </Link>
                    )}
                  </span>
                )}
            />
          </div>

          <InfoRow
            label={t('detail.approvalLabel')}
            value={task.approvalMode === 'full-access'
              ? t('approvalMode.full-access.label', { ns: 'assistant' })
              : t('approvalMode.readonly.label', { ns: 'assistant' })}
          />

          {task.lastThreadId && (
            <>
              <Separator />
              <div className="flex items-center justify-between gap-4 text-sm">
                <span className="text-muted-foreground">{t('detail.lastThreadLabel')}</span>
                <Link to={`/chat/${task.lastThreadId}`} className="text-primary hover:underline">
                  {t('detail.viewThread')}
                </Link>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* 提示词 */}
      <Card>
        <CardHeader><CardTitle className="text-base">{t('detail.promptTitle')}</CardTitle></CardHeader>
        <CardContent>
          <pre className="whitespace-pre-wrap break-words rounded-md bg-muted/50 p-3 text-sm">
            {task.prompt}
          </pre>
        </CardContent>
      </Card>

      <TaskFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        task={task}
        onSaved={() => { void refreshAll(); }}
      />

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('delete.title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('delete.description', { name: task.name })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy === 'delete'}>{t('delete.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={busy === 'delete'}
              onClick={(e) => {
                // 阻止默认立即关闭，等接口回包后再关
                e.preventDefault();
                void handleDelete();
              }}
            >
              {busy === 'delete' && <Loader2 className="mr-2 size-4 animate-spin" />}
              {t('delete.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** 详情里的一行「标签 + 值」 */
function InfoRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="text-sm">{value}</div>
    </div>
  );
}
