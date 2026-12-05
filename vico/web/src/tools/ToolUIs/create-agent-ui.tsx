/**
 * create_agent 工具 UI — 渲染「创建 / 更新 Agent」的审批与结果卡片。
 *
 * 该工具服务端 policy=always（必须审批），因此：
 * - 审批态展示草稿配置（新建）或变更目标（更新），且不提供「始终允许」，
 *   防止 session 级放行绕过后续写入的审批；
 * - 成功后 invalidate `['agents']` 与 `['agent', id]`，让侧边栏、选择器、详情页同步刷新，
 *   并提供「打开 Agent」直接跳转 `/agents/:id`。
 */
import {useEffect} from 'react';
import type {ToolCallMessagePartComponent} from '@assistant-ui/react';
import {useTranslation} from 'react-i18next';
import {useNavigate} from 'react-router-dom';
import {useQueryClient} from '@tanstack/react-query';
import {ArrowRight, Bot, UserRoundPen, UserRoundPlus} from 'lucide-react';
import {ToolCard} from './tool-card';
import type {CreateAgentArgs, CreateAgentResult} from '../create-agent.tool';

/** 完成态结果视图 — 新建/更新后的 Agent 名称、模型、技能 + 跳转入口 */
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
          {t(
            result.mode === 'created' ? 'tool.createAgent.done' : 'tool.createAgent.updated',
            {name: result.name},
          )}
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
 * 创建/更新 Agent 渲染器 — 审批态展示目标配置，完成态展示结果与跳转入口。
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
  const isUpdate = !!args.agent_id;

  // 写入成功后刷新 Agent 列表与详情（侧边栏 / 选择器 / Agent 页 / 详情页）
  useEffect(() => {
    if (status.type === 'complete' && result?.id && approval?.approved !== false) {
      void queryClient.invalidateQueries({queryKey: ['agents']});
      void queryClient.invalidateQueries({queryKey: ['agent', result.id]});
    }
  }, [status.type, result?.id, approval?.approved, queryClient]);

  // 审批态展示的草稿配置：更新时先展示目标 ID，模型名在创建前只有 model_id
  const approvalDetails = [
    ...(isUpdate
      ? [{label: t('tool.createAgent.agentIdLabel'), value: args.agent_id!}]
      : []),
    ...(args.name ? [{label: t('tool.createAgent.nameLabel'), value: args.name}] : []),
    ...(args.model_id
      ? [{label: t('tool.createAgent.modelLabel'), value: args.model_id}]
      : (isUpdate ? [] : [{label: t('tool.createAgent.modelLabel'), value: t('tool.createAgent.defaultModel')}])),
    ...(args.skills
      ? [{
        label: t('tool.createAgent.skillsLabel'),
        value: args.skills.length ? args.skills.join('、') : t('tool.createAgent.noSkills'),
      }]
      : []),
    ...(args.system_prompt
      ? [{
        label: t('tool.createAgent.promptLabel'),
        value: args.system_prompt.length > 120
          ? `${args.system_prompt.slice(0, 120)}…`
          : args.system_prompt,
      }]
      : []),
  ];

  const title = isUpdate ? t('tool.createAgent.updateTitle') : t('tool.createAgent.title');
  const Icon = isUpdate ? UserRoundPen : UserRoundPlus;

  return (
    <ToolCard
      title={title}
      subtitle={args.name ?? args.agent_id}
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
        isUpdate ? 'tool.createAgent.updateApprovalTitle' : 'tool.createAgent.approvalTitle',
      )}
      approvalDescription={t(
        isUpdate ? 'tool.createAgent.updateApprovalDescription' : 'tool.createAgent.approvalDescription',
      )}
      approvalDetails={approvalDetails}
      allowAlways={false}
      errorLabel={t('tool.card.failed', {name: title})}
      runningLabel={t(isUpdate ? 'tool.createAgent.updating' : 'tool.createAgent.running')}
      rejectedLabel={t(
        isUpdate ? 'tool.createAgent.updateRejected' : 'tool.createAgent.rejected',
      )}
    >
      {result && <CreateAgentResultView result={result} />}
    </ToolCard>
  );
};