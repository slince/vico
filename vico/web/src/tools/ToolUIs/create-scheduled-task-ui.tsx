/**
 * create_scheduled_task 工具 UI — 渲染「新建 / 更新定时任务」的审批与结果卡片。
 *
 * 该工具服务端 policy=always（必须审批），因此：
 * - 审批态展示即将落库的配置（任务名 / Agent / 运行时机 / 时区 / 投递 / 提示词片段），
 *   更新态额外标出目标任务，未列出的字段按「保持不变」处理；
 * - 不提供「始终允许」，避免 session 级放行让后续改排期、改提示词跳过审批；
 * - 成功后 invalidate `['scheduled-tasks']` 与 `['scheduled-tasks', id]`，
 *   让任务列表页、详情页同步刷新，并提供「打开任务」直达 `/tasks/:id`。
 */
import {useEffect} from 'react';
import type {ToolCallMessagePartComponent} from '@assistant-ui/react';
import {useTranslation} from 'react-i18next';
import {useNavigate} from 'react-router-dom';
import {useQueryClient} from '@tanstack/react-query';
import {ArrowRight, CalendarClock, CalendarPlus, CalendarSync} from 'lucide-react';
import {ToolCard} from './tool-card';
import type {
  CreateScheduledTaskArgs,
  CreateScheduledTaskResult,
  ScheduledTaskScheduleArgs,
} from '../create-scheduled-task.tool';

/** i18n 翻译函数的最小签名（只用到 t(key, opts)） */
type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 两位补零，用于把 9:5 渲染成 09:05 */
const pad2 = (n: number): string => String(n).padStart(2, '0');

/**
 * 把工具入参里的运行时机渲染成人话。
 *
 * 与服务端 `scheduleToCron` 的语义保持一致，但不复算 cron —— 最终以服务端返回的
 * `cron` 为准，这里只用于审批态让用户看懂「大概什么时候跑」。
 *
 * @param schedule - 入参中的运行时机
 * @param t - assistant 命名空间的翻译函数
 * @returns 例如「每天 09:30」「每周一 08:00」「每小时第 15 分」「0 9 * * 1-5」
 */
function describeSchedule(schedule: ScheduledTaskScheduleArgs | undefined, t: Translate): string {
  if (!schedule) return t('tool.createScheduledTask.scheduleMissing');

  switch (schedule.type) {
    case 'hourly':
      return t('tool.createScheduledTask.scheduleHourly', {minute: schedule.minute});
    case 'daily':
      return t('tool.createScheduledTask.scheduleDaily', {
        time: `${pad2(schedule.hour)}:${pad2(schedule.minute)}`,
      });
    case 'weekly':
      return t('tool.createScheduledTask.scheduleWeekly', {
        weekday: t(`tool.createScheduledTask.weekday.${schedule.weekday}`),
        time: `${pad2(schedule.hour)}:${pad2(schedule.minute)}`,
      });
    case 'custom':
      return t('tool.createScheduledTask.scheduleCustom', {cron: schedule.cron});
    default:
      return t('tool.createScheduledTask.scheduleMissing');
  }
}

/** 完成态结果视图 — 任务名、执行 Agent、排期与跳转入口 */
function CreateScheduledTaskResultView({result}: {result: CreateScheduledTaskResult}) {
  const {t} = useTranslation('assistant');
  const navigate = useNavigate();

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.05] text-muted-foreground">
          <CalendarClock size={14} />
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{result.name}</p>
          <p className="truncate text-[11px] text-muted-foreground">
            {[result.agent_name || null, result.cron].filter(Boolean).join(' · ')}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] text-muted-foreground">
          {result.status === 'paused'
            ? t('tool.createScheduledTask.donePaused', {name: result.name})
            : result.next_run_at_text
              ? t('tool.createScheduledTask.nextRun', {time: result.next_run_at_text})
              : t('tool.createScheduledTask.done', {name: result.name})}
        </p>
        <button
          type="button"
          onClick={() => navigate(`/tasks/${result.id}`)}
          className="flex items-center gap-1 text-[11px] font-medium text-foreground/80 hover:text-foreground"
        >
          {t('tool.createScheduledTask.open')}
          <ArrowRight size={12} />
        </button>
      </div>
    </div>
  );
}

/**
 * 新建/更新定时任务渲染器 — 审批态展示待写入配置，完成态展示结果与跳转入口。
 */
export const CreateScheduledTaskRenderer: ToolCallMessagePartComponent<
  CreateScheduledTaskArgs,
  CreateScheduledTaskResult
> = ({status, args, result, isError, approval, interrupt, resume, addResult, respondToApproval}) => {
  const {t} = useTranslation('assistant');
  const queryClient = useQueryClient();
  const isUpdate = !!args.task_id;

  // 写入成功后刷新任务列表与详情（列表页 / 详情页 / 侧边栏计数）
  useEffect(() => {
    if (status.type === 'complete' && result?.id && approval?.approved !== false) {
      void queryClient.invalidateQueries({queryKey: ['scheduled-tasks']});
      void queryClient.invalidateQueries({queryKey: ['scheduled-tasks', result.id]});
    }
  }, [status.type, result?.id, approval?.approved, queryClient]);

  // 审批态展示待写入的字段：只列显式给出的，未给出的交给「保持不变」语义
  const approvalDetails: {label: string; value: string}[] = [
    ...(isUpdate
      ? [{label: t('tool.createScheduledTask.taskIdLabel'), value: args.task_id!}]
      : []),
    ...(args.name ? [{label: t('tool.createScheduledTask.nameLabel'), value: args.name}] : []),
    ...(args.agent_id
      ? [{label: t('tool.createScheduledTask.agentLabel'), value: args.agent_id}]
      : (isUpdate ? [] : [{label: t('tool.createScheduledTask.agentLabel'), value: t('tool.createScheduledTask.currentAgent')}])),
    ...(args.schedule
      ? [{label: t('tool.createScheduledTask.scheduleLabel'), value: describeSchedule(args.schedule, t)}]
      : []),
    ...(args.timezone
      ? [{label: t('tool.createScheduledTask.timezoneLabel'), value: args.timezone}]
      : []),
    ...(args.delivery
      ? [{
        label: t('tool.createScheduledTask.deliveryLabel'),
        value: args.delivery.mode === 'existing-thread'
          ? t('tool.createScheduledTask.deliveryExisting', {threadId: args.delivery.threadId})
          : t('tool.createScheduledTask.deliveryNew'),
      }]
      : []),
    ...(args.enabled !== undefined
      ? [{
        label: t('tool.createScheduledTask.enabledLabel'),
        value: args.enabled
          ? t('tool.createScheduledTask.enabledOn')
          : t('tool.createScheduledTask.enabledOff'),
      }]
      : []),
    ...(args.prompt
      ? [{
        label: t('tool.createScheduledTask.promptLabel'),
        value: args.prompt.length > 120 ? `${args.prompt.slice(0, 120)}…` : args.prompt,
      }]
      : []),
  ];

  const title = isUpdate
    ? t('tool.createScheduledTask.updateTitle')
    : t('tool.createScheduledTask.title');
  const Icon = isUpdate ? CalendarSync : CalendarPlus;

  return (
    <ToolCard
      title={title}
      subtitle={args.name ?? args.task_id}
      icon={Icon}
      status={status}
      result={result}
      isError={isError}
      approval={approval}
      interrupt={interrupt}
      resume={resume}
      addResult={addResult}
      respondToApproval={respondToApproval}
      approvalTitle={t(
        isUpdate
          ? 'tool.createScheduledTask.updateApprovalTitle'
          : 'tool.createScheduledTask.approvalTitle',
      )}
      approvalDescription={t(
        isUpdate
          ? 'tool.createScheduledTask.updateApprovalDescription'
          : 'tool.createScheduledTask.approvalDescription',
      )}
      approvalDetails={approvalDetails}
      allowAlways={false}
      errorLabel={t('tool.card.failed', {name: title})}
      runningLabel={t(
        isUpdate
          ? 'tool.createScheduledTask.updating'
          : 'tool.createScheduledTask.running',
      )}
      rejectedLabel={t(
        isUpdate
          ? 'tool.createScheduledTask.updateRejected'
          : 'tool.createScheduledTask.rejected',
      )}
    >
      {result && <CreateScheduledTaskResultView result={result} />}
    </ToolCard>
  );
};
