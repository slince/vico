/**
 * 定时任务表单弹窗 — 新建与编辑共用。
 *
 * 表单联动：
 * - 运行时机（每小时 / 每天 / 每周 / 自定义 cron）切换后，第二个下拉只渲染该类型需要的字段；
 * - 投递方式选「投递到已有会话」时才级联出会话选择器。
 *
 * 校验分两层：提交前逐项检查并就地报错（不拦在最后弹一个概括性提示），
 * 服务端仍会再校验一次，前端这层只负责即时反馈。
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';

import { api } from '@/api/client';
import { Button } from '@/components/ui/button';
import {
  ThreadPicker,
  ThreadPickerTrigger,
  type ThreadPickerItem,
} from '@/components/thread-picker';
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
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import {
  buildCronPreview,
  taskToFormState,
  validateCronExpression,
  WEEKDAY_ORDER,
  type ScheduleConfig,
  type ScheduleType,
  type ScheduledTask,
  type TaskApprovalMode,
  type TaskPayload,
} from './types';

interface TaskFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 传入则为编辑态，否则为新建 */
  task?: ScheduledTask | null;
  /** 保存成功回调（由列表 / 详情页触发刷新） */
  onSaved: () => void;
}

/** Agent 下拉项 */
interface AgentOption {
  id: string;
  name: string;
}

/** 会话下拉项 — 与 Agent 页顶栏会话切换器共用同一份结构 */
type ThreadOption = ThreadPickerItem;

/** 两位数补零 */
const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 表单错误码，全部走 i18n 渲染 */
type ErrorKey =
  | 'name'
  | 'prompt'
  | 'agent'
  | 'cronEmpty'
  | 'cronSegments'
  | 'cronField'
  | 'thread';

export function TaskFormDialog({ open, onOpenChange, task, onSaved }: TaskFormDialogProps) {
  // 审批模式的 label 复用 chat 页面同一组 key（assistant.approvalMode.*），
  // 只有无人值守的补充说明留在本模块的 approval.hint.*
  const { t } = useTranslation(['scheduled-tasks', 'assistant']);
  const isEdit = !!task;

  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [agentId, setAgentId] = useState('');
  const [scheduleType, setScheduleType] = useState<ScheduleType>('daily');
  const [minute, setMinute] = useState(0);
  const [hour, setHour] = useState(9);
  const [weekday, setWeekday] = useState(1);
  const [cronText, setCronText] = useState('0 9 * * *');
  const [deliveryMode, setDeliveryMode] = useState<'new-thread' | 'existing-thread'>('new-thread');
  const [threadId, setThreadId] = useState('');
  const [approvalMode, setApprovalMode] = useState<TaskApprovalMode>('readonly');

  const [errors, setErrors] = useState<Partial<Record<ErrorKey, boolean>>>({});
  const [submitting, setSubmitting] = useState(false);

  // 每次打开弹窗都按当前任务重置，避免编辑不同任务时残留上一次输入
  useEffect(() => {
    if (!open) return;
    setErrors({});
    if (task) {
      const form = taskToFormState(task);
      setName(form.name);
      setPrompt(form.prompt);
      setAgentId(form.agentId);
      setScheduleType(form.scheduleType);
      setMinute(form.minute);
      setHour(form.hour);
      setWeekday(form.weekday);
      setCronText(form.cron || '0 9 * * *');
      setDeliveryMode(form.deliveryMode);
      setThreadId(form.threadId);
      setApprovalMode(form.approvalMode);
    } else {
      setName('');
      setPrompt('');
      setAgentId('');
      setScheduleType('daily');
      setMinute(0);
      setHour(9);
      setWeekday(1);
      setCronText('0 9 * * *');
      setDeliveryMode('new-thread');
      setThreadId('');
      setApprovalMode('readonly');
    }
  }, [open, task]);

  const { data: agents } = useQuery<AgentOption[]>({
    queryKey: ['agents'],
    queryFn: () => api('/agents'),
    enabled: open,
  });

  const { data: threads } = useQuery<ThreadOption[]>({
    queryKey: ['threads', 'for-scheduled-task'],
    queryFn: () => api<ThreadOption[]>('/threads'),
    // 只有选了「投递到已有会话」才需要拉会话列表
    enabled: open && deliveryMode === 'existing-thread',
  });

  /** agentId → 名称，用于在选择器里标出会话属于哪个 Agent */
  const agentNames = useMemo(
    () => new Map((agents ?? []).map((agent) => [agent.id, agent.name])),
    [agents],
  );

  const selectedThread = (threads ?? []).find((thread) => thread.id === threadId);
  const selectedThreadLabel = selectedThread
    ? selectedThread.title?.trim() || t('form.untitledThread')
    : undefined;

  const scheduleConfig: ScheduleConfig = useMemo(() => {
    if (scheduleType === 'custom') return { cron: cronText };
    if (scheduleType === 'hourly') return { minute };
    if (scheduleType === 'daily') return { hour, minute };
    return { weekday, hour, minute };
  }, [scheduleType, cronText, minute, hour, weekday]);

  const cronPreview = buildCronPreview(scheduleType, scheduleConfig);

  /** 把当前表单收敛成请求体；校验不通过时返回 null 并就地标红 */
  function buildPayload(): TaskPayload | null {
    const nextErrors: Partial<Record<ErrorKey, boolean>> = {};

    if (!name.trim()) nextErrors.name = true;
    if (!prompt.trim()) nextErrors.prompt = true;
    if (!agentId) nextErrors.agent = true;

    if (scheduleType === 'custom') {
      const cronError = validateCronExpression(cronText);
      if (cronError === 'empty') nextErrors.cronEmpty = true;
      else if (cronError === 'segments') nextErrors.cronSegments = true;
      else if (cronError === 'field') nextErrors.cronField = true;
    }

    if (deliveryMode === 'existing-thread' && !threadId) nextErrors.thread = true;

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return null;

    const schedule =
      scheduleType === 'hourly'
        ? ({ type: 'hourly', minute } as const)
        : scheduleType === 'daily'
          ? ({ type: 'daily', hour, minute } as const)
          : scheduleType === 'weekly'
            ? ({ type: 'weekly', weekday, hour, minute } as const)
            : ({ type: 'custom', cron: cronText.trim().replace(/\s+/g, ' ') } as const);

    return {
      name: name.trim(),
      prompt: prompt.trim(),
      agentId,
      schedule,
      delivery:
        deliveryMode === 'new-thread'
          ? { mode: 'new-thread' }
          : { mode: 'existing-thread', threadId },
      approvalMode,
    };
  }

  async function handleSubmit() {
    const payload = buildPayload();
    if (!payload) return;

    setSubmitting(true);
    try {
      if (isEdit && task) {
        await api(`/scheduled-tasks/${task.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        toast.success(t('form.saved'));
      } else {
        await api('/scheduled-tasks', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast.success(t('form.created'));
      }
      onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{isEdit ? t('form.editTitle') : t('form.createTitle')}</DialogTitle>
          <DialogDescription>{t('form.description')}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-6 py-2 sm:min-h-[520px] sm:grid-cols-[minmax(0,1fr)_20rem]">
          {/* 左栏：任务名称 + 提示词 */}
          <div className="flex min-h-0 flex-col gap-5">
            {/* 任务名称 */}
            <div className="space-y-2">
              <Label htmlFor="task-name">{t('form.name')}</Label>
              <Input
                id="task-name"
                value={name}
                maxLength={64}
                placeholder={t('form.namePlaceholder')}
                onChange={(e) => setName(e.target.value)}
                aria-invalid={errors.name || undefined}
              />
              {errors.name && <p className="text-xs text-destructive">{t('form.errors.name')}</p>}
            </div>

            {/* 提示词：占满左栏剩余高度 */}
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              <Label htmlFor="task-prompt">{t('form.prompt')}</Label>
              <Textarea
                id="task-prompt"
                value={prompt}
                rows={12}
                maxLength={8000}
                placeholder={t('form.promptPlaceholder')}
                onChange={(e) => setPrompt(e.target.value)}
                aria-invalid={errors.prompt || undefined}
                className="min-h-[240px] flex-1 resize-none"
              />
              {errors.prompt
                ? <p className="text-xs text-destructive">{t('form.errors.prompt')}</p>
                : <p className="text-xs text-muted-foreground">{t('form.promptHint')}</p>}
            </div>
          </div>

          {/* 右栏：Agent / 运行时机 / 审批策略 / 投递方式 */}
          <div className="space-y-5">
            {/* Agent */}
            <div className="space-y-2">
              <Label>{t('form.agent')}</Label>
              <Select value={agentId} onValueChange={setAgentId}>
                <SelectTrigger aria-invalid={errors.agent || undefined}>
                  <SelectValue placeholder={t('form.agentPlaceholder')} />
                </SelectTrigger>
                <SelectContent>
                  {(agents ?? []).map((agent) => (
                    <SelectItem key={agent.id} value={agent.id}>{agent.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.agent && <p className="text-xs text-destructive">{t('form.errors.agent')}</p>}
            </div>

            {/* 运行时机：第一级 */}
            <div className="space-y-2">
              <Label>{t('form.scheduleType')}</Label>
              <Select
                value={scheduleType}
                onValueChange={(value) => setScheduleType(value as ScheduleType)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="hourly">{t('schedule.hourly')}</SelectItem>
                  <SelectItem value="daily">{t('schedule.daily')}</SelectItem>
                  <SelectItem value="weekly">{t('schedule.weekly')}</SelectItem>
                  <SelectItem value="custom">{t('schedule.custom')}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* 运行时机：第二级，随第一级联动 */}
            {scheduleType === 'hourly' && (
              <div className="space-y-2">
                <Label htmlFor="task-minute">{t('form.minute')}</Label>
                <Select value={String(minute)} onValueChange={(v) => setMinute(Number(v))}>
                  <SelectTrigger id="task-minute">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: 60 }, (_, i) => i).map((m) => (
                      <SelectItem key={m} value={String(m)}>
                        {t('form.minuteOption', { minute: m })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {scheduleType === 'daily' && (
              <div className="space-y-2">
                <Label htmlFor="task-time">{t('form.time')}</Label>
                <Input
                  id="task-time"
                  type="time"
                  value={`${pad2(hour)}:${pad2(minute)}`}
                  onChange={(e) => {
                    const [h, m] = e.target.value.split(':');
                    if (h) setHour(Number(h));
                    if (m) setMinute(Number(m));
                  }}
                  className="w-40"
                />
              </div>
            )}

            {scheduleType === 'weekly' && (
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>{t('form.weekday')}</Label>
                  <Select value={String(weekday)} onValueChange={(v) => setWeekday(Number(v))}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {WEEKDAY_ORDER.map((d) => (
                        <SelectItem key={d} value={String(d)}>{t(`weekday.${d}`)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="task-time-weekly">{t('form.time')}</Label>
                  <Input
                    id="task-time-weekly"
                    type="time"
                    value={`${pad2(hour)}:${pad2(minute)}`}
                    onChange={(e) => {
                      const [h, m] = e.target.value.split(':');
                      if (h) setHour(Number(h));
                      if (m) setMinute(Number(m));
                    }}
                  />
                </div>
              </div>
            )}

            {scheduleType === 'custom' && (
              <div className="space-y-2">
                <Label htmlFor="task-cron">{t('form.cron')}</Label>
                <Input
                  id="task-cron"
                  value={cronText}
                  placeholder={t('form.cronPlaceholder')}
                  onChange={(e) => setCronText(e.target.value)}
                  aria-invalid={
                    errors.cronEmpty || errors.cronSegments || errors.cronField || undefined
                  }
                />
                {errors.cronEmpty && <p className="text-xs text-destructive">{t('form.errors.cronEmpty')}</p>}
                {errors.cronSegments && <p className="text-xs text-destructive">{t('form.errors.cronSegments')}</p>}
                {errors.cronField && <p className="text-xs text-destructive">{t('form.errors.cronField')}</p>}
                <p className="text-xs text-muted-foreground">{t('form.cronHint')}</p>
              </div>
            )}

            {/* 审批策略：只给两档，其它档需要人工批准，无人值守跑不通 */}
            <div className="space-y-2">
              <Label>{t('form.approvalMode')}</Label>
              <Select
                value={approvalMode}
                onValueChange={(v) => setApprovalMode(v as TaskApprovalMode)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="readonly">
                    {t('approvalMode.readonly.label', { ns: 'assistant' })}
                  </SelectItem>
                  <SelectItem value="full-access">
                    {t('approvalMode.full-access.label', { ns: 'assistant' })}
                  </SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {t(`approval.hint.${approvalMode}`)}
              </p>
            </div>

            {/* cron 预览 */}
            {cronPreview && (
              <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                {t('form.cronPreview')}：<span className="font-mono text-foreground">{cronPreview}</span>
              </div>
            )}

            {/* 投递方式：第一级 */}
            <div className="space-y-2">
              <Label>{t('form.delivery')}</Label>
              <Select
                value={deliveryMode}
                onValueChange={(v) => setDeliveryMode(v as 'new-thread' | 'existing-thread')}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="new-thread">{t('delivery.newThread')}</SelectItem>
                  <SelectItem value="existing-thread">{t('delivery.existingThread')}</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{t(`delivery.hint.${deliveryMode}`)}</p>
            </div>

            {/* 投递方式：第二级，仅「已有会话」时出现 */}
            {deliveryMode === 'existing-thread' && (
              <div className="space-y-2">
                <Label>{t('form.targetThread')}</Label>
                <ThreadPicker
                  inline
                  threads={threads ?? []}
                  activeThreadId={threadId || undefined}
                  ungroupedLabel={t('form.agentSessionsGroup')}
                  emptyText={(threads?.length ?? 0) > 0 ? t('form.emptyGroup') : t('form.noThread')}
                  untitledLabel={t('form.untitledThread')}
                  searchable
                  searchPlaceholder={t('form.searchThread')}
                  onSelect={(thread) => setThreadId(thread.id)}
                  renderMeta={(thread) => {
                    const name = thread.agentId ? agentNames.get(thread.agentId) : undefined;
                    return name ? (
                      <span className="text-muted-foreground max-w-24 shrink-0 truncate text-[10px]">
                        {name}
                      </span>
                    ) : null;
                  }}
                  trigger={
                    <ThreadPickerTrigger
                      label={selectedThread ? selectedThreadLabel : undefined}
                      placeholder={t('form.targetThreadPlaceholder')}
                      invalid={errors.thread || undefined}
                      title={selectedThread ? selectedThreadLabel : t('form.targetThreadPlaceholder')}
                    />
                  }
                />
                {errors.thread
                  ? <p className="text-xs text-destructive">{t('form.errors.thread')}</p>
                  : (threads?.length ?? 0) === 0 && (
                    <p className="text-xs text-muted-foreground">{t('form.noThread')}</p>
                  )}
                </div>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            {t('form.cancel')}
          </Button>
          <Button onClick={handleSubmit} disabled={submitting}>
            {submitting && <Loader2 className="mr-2 size-4 animate-spin" />}
            {isEdit ? t('form.save') : t('form.create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
