/**
 * list_agents 工具 UI — 渲染 Agent 清单卡片。
 *
 * 只读结果整卡自定义（completeMode="bare"）：标题 + 计数 + 每行一个可点击条目，
 * 点击直接跳到 `/agents/:id`，方便用户从对话里发现并打开某个 Agent。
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
          {agent.skills.length > 0 && ` · ${t('tool.listAgents.skills', {count: agent.skills.length})}`}
        </span>
      </span>
      <ChevronRight size={12} className="shrink-0 text-muted-foreground/60 group-hover:text-muted-foreground" />
    </button>
  );
}

/** 完成态结果视图 — Agent 清单 */
function ListAgentsView({result}: {result: ListAgentsResult}) {
  const {t} = useTranslation('assistant');

  return (
    <div className="my-2 rounded-lg border border-border/60 bg-background/60">
      <div className="flex items-center gap-2 border-b border-border/60 px-2.5 py-2">
        <Users size={14} className="text-muted-foreground" />
        <span className="text-[13px] font-medium">{t('tool.listAgents.title')}</span>
        <span className="ml-auto text-[11px] text-muted-foreground">
          {t('tool.listAgents.count', {count: result.total})}
        </span>
      </div>
      {result.agents.length === 0 ? (
        <p className="px-2.5 py-3 text-[12px] text-muted-foreground">
          {t('tool.listAgents.empty')}
        </p>
      ) : (
        <div className="max-h-64 overflow-y-auto p-1">
          {result.agents.map((agent) => (
            <AgentRow key={agent.id} agent={agent} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Agent 列表渲染器 — 只读卡片，固定标题 + 可点击条目。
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

  return (
    <ToolCard
      title={t('tool.listAgents.title')}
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
      completeMode="bare"
    >
      {result && <ListAgentsView result={result} />}
    </ToolCard>
  );
};