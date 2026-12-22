/**
 * list_scheduled_tasks 工具 UI — 定时任务清单卡片。
 *
 * 完成态走 ToolCard 默认 card 模式：标题行由外壳统一提供（图标 + 标题 + 计数 + 折叠箭头，
 * 默认折叠），折叠体只渲染任务行；每行点击跳 `/tasks/:id`，
 * 方便用户从对话里直接查看某个任务的执行记录。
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

/**
 * 完成态结果视图 — 任务清单。
 *
 * 标题与计数由 ToolCard 标题行承载，这里只渲染任务行（或空态提示），
 * 避免与外壳重复一层标题栏。
 */
function ListScheduledTasksView({result}: {result: ListScheduledTasksResult}) {
  const {t} = useTranslation('assistant');

  // 流式结果可能暂时缺 tasks 字段，按空态渲染
  if (!result.tasks?.length) {
    return (
      <p className="px-1 py-1 text-[12px] text-muted-foreground">
        {t('tool.listScheduledTasks.empty')}
      </p>
    );
  }

  return (
    <div className="max-h-64 overflow-y-auto">
      {result.tasks.map((task) => (
        <TaskRow key={task.id} task={task} />
      ))}
    </div>
  );
}

/**
 * 定时任务列表渲染器 — 完成态由 ToolCard 统一折叠，折叠体是可点击任务行。
 */
export const ListScheduledTasksRenderer: ToolCallMessagePartComponent<
  ListScheduledTasksArgs,
  ListScheduledTasksResult
> = ({status, result, isError, approval, interrupt, resume, addResult, respondToApproval}) => {
  const {t} = useTranslation('assistant');

  // 计数放在标题行副标题位，折叠时也能看到条数
  const countSubtitle =
    result?.total != null
      ? t('tool.listScheduledTasks.count', {count: result.total})
      : undefined;

  return (
    <ToolCard
      title={t('tool.listScheduledTasks.title')}
      subtitle={countSubtitle}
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
    >
      {result && <ListScheduledTasksView result={result} />}
    </ToolCard>
  );
};
