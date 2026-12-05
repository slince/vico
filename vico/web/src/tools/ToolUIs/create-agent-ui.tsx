/**
 * create_agent 工具 UI — 渲染「创建 Agent」的审批与结果卡片。
 *
 * 该工具服务端 policy=always（必须审批），因此：
 * - 审批态展示草稿配置（名称/模型/技能/提示词摘要），且不提供「始终允许」，
 *   防止 session 级放行绕过后续创建的审批；
 * - 创建成功后 invalidate `['agents']` 查询，让侧边栏与 Agent 选择器立刻出现新 Agent，
 *   并提供「打开 Agent」直接跳转 `/agents/:id`。
 */
import {useEffect} from 'react';
import type {ToolCallMessagePartComponent} from '@assistant-ui/react';
import {useTranslation} from 'react-i18next';
import {useNavigate} from 'react-router-dom';
import {useQueryClient} from '@tanstack/react-query';
import {ArrowRight, Bot, UserRoundPlus} from 'lucide-react';
import {ToolCard} from './tool-card';
import type {CreateAgentArgs, CreateAgentResult} from '../create-agent.tool';

/** 完成态结果视图 — 新建 Agent 的名称/模型/技能 + 跳转入口 */
function CreateAgentResultView({result}: {result: CreateAgentResult}) {
  const {t} = useTranslation('assistant');
  const navigate = useNavigate();

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.05] text-muted-foreground">
          <Bot size={14} />
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{result.name}</p>
          <p className="truncate text-[11px] text-muted-foreground">{result.model_name}</p>
        </div>
      </div>

      {result.skills.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {result.skills.map((skill) => (
            <span
              key={skill}
              className="rounded-md bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground"
            >
              {skill}
            </span>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] text-muted-foreground">
          {t('tool.createAgent.done', {name: result.name})}
        </p>
        <button
          type="button"
          onClick={() => navigate(`/agents/${result.id}`)}
          className="flex items-center gap-1 text-[11px] font-medium text-foreground/80 hover:text-foreground"
        >
          {t('tool.createAgent.open')}
          <ArrowRight size={12} />
        </button>
      </div>
    </div>
  );
}

/**
 * 创建 Agent 渲染器 — 审批态展示草稿配置，完成态展示新 Agent 与跳转入口。
 */
export const CreateAgentRenderer: ToolCallMessagePartComponent<CreateAgentArgs, CreateAgentResult> = ({
  status,
  args,
  result,
  isError,
  approval,
  interrupt,
  resume,
  addResult,
  respondToApproval,
}) => {
  const {t} = useTranslation('assistant');
  const queryClient = useQueryClient();

  // 创建成功后刷新 Agent 列表（侧边栏 / Agent 选择器 / Agent 页共用 ['agents']）
  useEffect(() => {
    if (status.type === 'complete' && result?.id && approval?.approved !== false) {
      void queryClient.invalidateQueries({queryKey: ['agents']});
    }
  }, [status.type, result?.id, approval?.approved, queryClient]);

  // 审批态展示的草稿配置：模型在创建前只有 model_id，未指定即默认模型
  const approvalDetails = [
    {label: t('tool.createAgent.nameLabel'), value: args.name ?? ''},
    {
      label: t('tool.createAgent.modelLabel'),
      value: args.model_id || t('tool.createAgent.defaultModel'),
    },
    {
      label: t('tool.createAgent.skillsLabel'),
      value: args.skills?.length ? args.skills.join('、') : t('tool.createAgent.noSkills'),
    },
    ...(args.system_prompt
      ? [{
        label: t('tool.createAgent.promptLabel'),
        value: args.system_prompt.length > 120
          ? `${args.system_prompt.slice(0, 120)}…`
          : args.system_prompt,
      }]
      : []),
  ];

  return (
    <ToolCard
      title={t('tool.createAgent.title')}
      subtitle={args.name}
      icon={UserRoundPlus}
      status={status}
      result={result}
      isError={isError}
      approval={approval}
      interrupt={interrupt}
      resume={resume}
      addResult={addResult}
      respondToApproval={respondToApproval}
      approvalTitle={t('tool.createAgent.approvalTitle')}
      approvalDescription={t('tool.createAgent.approvalDescription')}
      approvalDetails={approvalDetails}
      allowAlways={false}
      errorLabel={t('tool.card.failed', {name: t('tool.createAgent.title')})}
      runningLabel={t('tool.createAgent.running')}
      rejectedLabel={t('tool.createAgent.rejected')}
    >
      {result && <CreateAgentResultView result={result} />}
    </ToolCard>
  );
};