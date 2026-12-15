/**
 * list_scheduled_tasks 工具 UI — 定时任务清单卡片。
 *
 * 只读结果整卡自定义（completeMode="bare"）：标题 + 计数 + 每行一条任务，
 * 点击跳 `/tasks/:id`，方便用户从对话里直接查看某个任务的执行记录。
 * 状态与「下次运行 / 上次失败」放在副行，回答「它还在跑吗」这类追问时不用再点进去。
 */
import type {ToolCallMessagePartComponent} from '@assistant-ui/react';
import {useTranslation} from 'react-i18next';
import {useNavigate} from 'react-router-dom';
import {CalendarClock, ChevronRight} from 'lucide-react';
import {ToolCard} from './tool-card';
import {cn} from '@/lib/utils';
import type {
  ListScheduledTasksArgs,
  ListScheduledTasksResult,
  ScheduledTaskItem,
} from '../list-scheduled-tasks.tool';

/** 单个任务行 — 名称 + 状态徽标，副行展示 Agent、cron 与下次运行时间 */
function TaskRow({task}: {task: ScheduledTaskItem}) {
  const {t} = useTranslation('assistant');
  const navigate = useNavigate();
  const paused = task.status === 'paused';

  // 副行信息按「Agent · cron」拼接，Agent 已删除时只留 cron
  const meta = [task.agent_name || null, task.cron].filter(Boolean).join(' · ');

  return (
    <button
      type="button"
      onClick={() => navigate(`/tasks/${task.id}`)}
      className="group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/50"
    >
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-foreground/[0.05] text-muted-foreground">
        <CalendarClock size={12} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className={cn('truncate text-[13px]', paused ? 'text-muted-foreground' : 'text-foreground')}>
            {task.name}
          </span>
          {paused ? (
            <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
              {t('tool.listScheduledTasks.paused')}
            </span>
          ) : (
            <span className="shrink-0 rounded bg-emerald-500/10 px-1 py-0.5 text-[10px] text-emerald-600 dark:text-emerald-400">
              {t('tool.listScheduledTasks.active')}
            </span>
          )}
          {task.last_run_status === 'error' && (
            <span className="shrink-0 rounded bg-destructive/10 px-1 py-0.5 text-[10px] text-destructive">
              {t('tool.listScheduledTasks.lastFailed')}
            </span>
          )}
        </span>
        <span className="block truncate text-[11px] text-muted-foreground">{meta}</span>
      </span>
      <span className="shrink-0 text-right text-[11px] text-muted-foreground">
        {task.next_run_at_text
          ? t('tool.listScheduledTasks.nextRun', {time: task.next_run_at_text})
          : t('tool.listScheduledTasks.noNextRun')}
      </span>
      <ChevronRight
        size={12}
        className="shrink-0 text-muted-foreground/60 group-hover:text-muted-foreground"
      />
    </button>
  );
}

/** 完成态结果视图 — 任务清单 */
function ListScheduledTasksView({result}: {result: ListScheduledTasksResult}) {
  const {t} = useTranslation('assistant');

  return (
    <div className="my-2 rounded-lg border border-border/60 bg-background/60">
      <div className="flex items-center gap-2 border-b border-border/60 px-2.5 py-2">
        <CalendarClock size={14} className="text-muted-foreground" />
        <span className="text-[13px] font-medium">{t('tool.listScheduledTasks.title')}</span>
        <span className="ml-auto text-[11px] text-muted-foreground">
          {t('tool.listScheduledTasks.count', {count: result.total})}
        </span>
      </div>
      {result.tasks.length === 0 ? (
        <p className="px-2.5 py-3 text-[12px] text-muted-foreground">
          {t('tool.listScheduledTasks.empty')}
        </p>
      ) : (
        <div className="max-h-64 overflow-y-auto p-1">
          {result.tasks.map((task) => (
            <TaskRow key={task.id} task={task} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 定时任务列表渲染器 — 只读卡片，固定标题 + 可点击条目。
 */
export const ListScheduledTasksRenderer: ToolCallMessagePartComponent<
  ListScheduledTasksArgs,
  ListScheduledTasksResult
> = ({status, result, isError, approval, interrupt, resume, addResult, respondToApproval}) => {
  const {t} = useTranslation('assistant');

  return (
    <ToolCard
      title={t('tool.listScheduledTasks.title')}
      icon={CalendarClock}
      status={status}
      result={result}
      isError={isError}
      approval={approval}
      interrupt={interrupt}
      resume={resume}
      addResult={addResult}
      respondToApproval={respondToApproval}
      approvalTitle={t('tool.listScheduledTasks.approvalTitle')}
      runningLabel={t('tool.listScheduledTasks.running')}
      rejectedLabel={t('tool.listScheduledTasks.rejected')}
      completeMode="bare"
    >
      {result && <ListScheduledTasksView result={result} />}
    </ToolCard>
  );
};
