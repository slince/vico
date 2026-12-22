/**
 * list_agents 工具 UI — 渲染 Agent 清单卡片。
 *
 * 完成态走 ToolCard 默认 card 模式：标题行由外壳统一提供（图标 + 标题 + 计数 + 折叠箭头，
 * 默认折叠），折叠体只渲染清单行；每行可点击，直接跳到 `/agents/:id`，
 * 方便用户从对话里发现并打开某个 Agent。
 */
import type {ToolCallMessagePartComponent} from '@assistant-ui/react';
import {useTranslation} from 'react-i18next';
import {useNavigate} from 'react-router-dom';
import {ChevronRight, Users} from 'lucide-react';
import {ToolCard} from './tool-card';
import {cn} from '@/lib/utils';
import type {ListAgentsArgs, ListAgentsResult} from '../list-agents.tool';

/** 单个 Agent 行 */
function AgentRow({agent}: {agent: ListAgentsResult['agents'][number]}) {
  const {t} = useTranslation('assistant');
  const navigate = useNavigate();

  return (
    <button
      type="button"
      onClick={() => navigate(`/agents/${agent.id}`)}
      className="group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/50"
    >
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-foreground/[0.05] text-muted-foreground">
        <Users size={12} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className={cn('truncate text-[13px]', agent.enabled ? 'text-foreground' : 'text-muted-foreground line-through')}>
            {agent.name}
          </span>
          {agent.is_default === 1 && (
            <span className="shrink-0 rounded bg-emerald-500/10 px-1 py-0.5 text-[10px] text-emerald-600 dark:text-emerald-400">
              {t('tool.listAgents.default')}
            </span>
          )}
          {!agent.enabled && (
            <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
              {t('tool.listAgents.disabled')}
            </span>
          )}
        </span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {agent.model_name || agent.model_id}
        </span>
      </span>
      <ChevronRight size={12} className="shrink-0 text-muted-foreground/60 group-hover:text-muted-foreground" />
    </button>
  );
}

/**
 * 完成态结果视图 — Agent 清单。
 *
 * 标题与计数由 ToolCard 标题行承载，这里只渲染可点击条目（或空态提示），
 * 避免与外壳重复一层标题栏。
 */
function ListAgentsView({result}: {result: ListAgentsResult}) {
  const {t} = useTranslation('assistant');

  // 流式结果可能暂时缺 agents 字段，按空态渲染
  if (!result.agents?.length) {
    return (
      <p className="px-1 py-1 text-[12px] text-muted-foreground">
        {t('tool.listAgents.empty')}
      </p>
    );
  }

  return (
    <div className="max-h-64 overflow-y-auto">
      {result.agents.map((agent) => (
        <AgentRow key={agent.id} agent={agent} />
      ))}
    </div>
  );
}

/**
 * Agent 列表渲染器 — 完成态由 ToolCard 统一折叠，折叠体是可点击条目清单。
 */
export const ListAgentsRenderer: ToolCallMessagePartComponent<ListAgentsArgs, ListAgentsResult> = ({
  status,
  result,
  isError,
  approval,
  interrupt,
  resume,
  addResult,
  respondToApproval,
}) => {
  const {t} = useTranslation('assistant');

  // 计数放在标题行副标题位（与 bash 的 description、read 的路径一致），折叠时也能看到条数
  const countSubtitle =
    result?.total != null ? t('tool.listAgents.count', {count: result.total}) : undefined;

  return (
    <ToolCard
      title={t('tool.listAgents.title')}
      subtitle={countSubtitle}
      icon={Users}
      status={status}
      result={result}
      isError={isError}
      approval={approval}
      interrupt={interrupt}
      resume={resume}
      addResult={addResult}
      respondToApproval={respondToApproval}
      approvalTitle={t('tool.listAgents.approvalTitle')}
      runningLabel={t('tool.listAgents.running')}
      rejectedLabel={t('tool.listAgents.rejected')}
    >
      {result && <ListAgentsView result={result} />}
    </ToolCard>
  );
};