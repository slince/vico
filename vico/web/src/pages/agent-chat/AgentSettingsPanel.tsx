import {useMemo, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {ChevronRight, Puzzle} from 'lucide-react';

import {api} from '@/api/client';
import {AgentPromptPanel} from './AgentPromptPanel';
import {AgentSkillsPanel} from './AgentSkillsPanel';
import {AgentMemoryPanel} from './AgentMemoryPanel';
import {
  AGENT_AVATAR_COLORS,
  AGENT_AVATAR_ICONS,
  AgentAvatar,
} from '@/components/agent-avatar';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {Slider} from '@/components/ui/slider';
import {Switch} from '@/components/ui/switch';
import {cn} from '@/lib/utils';

/** 侧边栏编辑区读到的 Agent 形状（字段与 PATCH /agents/:id 对齐） */
export interface PanelAgent {
  id: string;
  name: string;
  avatar_icon?: string;
  avatar_color?: string;
  system_prompt?: string;
  model_id?: string;
  temperature?: number;
  max_steps?: number;
  rag_mode?: string;
  skills?: string[];
  kb_id?: string | null;
  enabled?: boolean;
  is_default?: number;
}

interface ModelItem {
  id: string;
  provider: string;
  model_name: string;
  model_type: string;
}

interface KbItem {
  id: string;
  name: string;
}

type RowKey = 'name' | 'model' | 'temperature' | 'maxSteps' | 'ragMode' | 'kb';

interface AgentSettingsPanelProps {
  agent: PanelAgent;
  onBack: () => void;
}

/**
 * 侧边栏内的 Agent 编辑区。
 *
 * 与独立配置页字段一致（名称 / 头像 / 提示词 / 模型 / 温度 / 步数 / 检索模式 /
 * 技能 / 知识库），但改成侧边栏形态：分组 + 「标签 — 当前值 ›」行，点行就地展开控件，
 * 贴合窄栏的操作习惯。
 */
export function AgentSettingsPanel({agent, onBack}: AgentSettingsPanelProps) {
  const {t} = useTranslation('agents');
  const queryClient = useQueryClient();
  const [openRow, setOpenRow] = useState<RowKey | null>(null);
  // 提示词与技能都不在行内展开，点行进独立页
  const [showPrompt, setShowPrompt] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const [showMemory, setShowMemory] = useState(false);

  const [name, setName] = useState(agent.name);
  // 滑块拖动中的实时值：提交才落库，但读数要跟着手走
  const [temperatureView, setTemperatureView] = useState(agent.temperature ?? 0.7);
  const [maxStepsView, setMaxStepsView] = useState(agent.max_steps ?? 10);

  const {data: models} = useQuery<ModelItem[]>({
    queryKey: ['models'],
    queryFn: () => api('/models'),
    staleTime: 60_000,
  });
  const {data: memory} = useQuery<{content: string; exists: boolean}>({
    queryKey: ['agent-memory', agent.id],
    queryFn: () => api(`/agents/${agent.id}/memory`),
    staleTime: 30_000,
    retry: false,
  });
  const {data: kbs} = useQuery<KbItem[]>({
    queryKey: ['knowledge-bases'],
    queryFn: () => api('/knowledge-bases'),
    staleTime: 60_000,
  });

  // 所有字段共用一次 PATCH，成功后刷新 agent 缓存
  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api(`/agents/${agent.id}`, {method: 'PATCH', body: JSON.stringify(body)}),
    onSuccess: () => {
      queryClient.invalidateQueries({queryKey: ['agent', agent.id]});
      queryClient.invalidateQueries({queryKey: ['agents']});
    },
  });

  const saveKb = useMutation({
    mutationFn: (kbId: string | null) =>
      api(`/agents/${agent.id}/knowledge`, {
        method: 'PUT',
        body: JSON.stringify({kb_id: kbId, mode: 'auto'}),
      }),
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['agent', agent.id]}),
  });

  const boundSkills = agent.skills ?? [];
  const chatModels = useMemo(
    () => (models ?? []).filter((m) => m.model_type === 'chat'),
    [models],
  );
  const modelLabel =
    chatModels.find((m) => m.id === agent.model_id)?.model_name ??
    (chatModels.length ? t('modelSelectPlaceholder') : t('noModelAvailable'));
  const kbLabel = (kbs ?? []).find((k) => k.id === agent.kb_id)?.name ?? t('panel.none');

  const toggleRow = (key: RowKey) => setOpenRow((cur) => (cur === key ? null : key));

  const row = (
    key: RowKey,
    label: string,
    value: React.ReactNode,
    content: React.ReactNode,
  ) => (
    <div key={key} className="rounded-lg">
      <button
        type="button"
        onClick={() => toggleRow(key)}
        className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[13px] transition-colors hover:bg-black/5 dark:hover:bg-white/5"
      >
        <span className="shrink-0">{label}</span>
        <span className="ml-auto min-w-0 truncate text-right text-xs text-muted-foreground">
          {value}
        </span>
        <ChevronRight
          size={14}
          className={cn(
            'shrink-0 text-muted-foreground/60 transition-transform',
            openRow === key && 'rotate-90',
          )}
        />
      </button>
      {openRow === key && <div className="px-2 pb-3 pt-1">{content}</div>}
    </div>
  );

  if (showMemory) {
    return (
      <AgentMemoryPanel
        agentId={agent.id}
        agentName={agent.name}
        onBack={() => setShowMemory(false)}
      />
    );
  }

  if (showSkills) {
    return (
      <AgentSkillsPanel
        agentId={agent.id}
        agentName={agent.name}
        selected={agent.skills ?? []}
        onBack={() => setShowSkills(false)}
      />
    );
  }

  if (showPrompt) {
    return (
      <AgentPromptPanel
        agentId={agent.id}
        agentName={agent.name}
        prompt={agent.system_prompt ?? ''}
        onBack={() => setShowPrompt(false)}
      />
    );
  }

  return (
    <div className="flex h-full flex-col">
      {/* 返回 + 标题 */}
      <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
        <Button variant="ghost" size="icon" className="size-7" onClick={onBack}>
          <ChevronRight size={16} className="rotate-180" />
        </Button>
        <span className="truncate text-sm">
          <span className="text-muted-foreground">{agent.name}</span>
          <span className="text-muted-foreground"> / </span>
          <span className="font-medium">{t('panel.settingsTitle')}</span>
        </span>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2 py-3">
        {/* 头像 + 名称卡 */}
        <div className="flex items-center gap-2.5 rounded-lg border px-2.5 py-2">
          <AgentAvatar
            icon={agent.avatar_icon}
            color={agent.avatar_color}
            name={agent.name}
            className="size-9"
          />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{agent.name}</span>
        </div>

        <section className="space-y-0.5">
          <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">
            {t('panel.sectionAgent')}
          </p>

          {row(
            'name',
            t('panel.name'),
            name,
            <div className="space-y-2">
              <Input
                value={name}
                maxLength={64}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && name.trim()) patch.mutate({name: name.trim()});
                }}
              />
              {/* 头像图标与配色 */}
              <div className="flex flex-wrap gap-1.5">
                {Object.keys(AGENT_AVATAR_ICONS).map((key) => (
                  <button
                    key={key}
                    type="button"
                    title={t(`avatar.icons.${key}`)}
                    onClick={() => patch.mutate({avatar_icon: key})}
                    className={cn(
                      'rounded-full ring-offset-2 ring-offset-background transition',
                      agent.avatar_icon === key ? 'ring-2 ring-primary' : 'hover:opacity-80',
                    )}
                  >
                    <AgentAvatar icon={key} color={agent.avatar_color} className="size-7" />
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {Object.keys(AGENT_AVATAR_COLORS).map((key) => (
                  <button
                    key={key}
                    type="button"
                    title={t(`avatar.colors.${key}`)}
                    onClick={() => patch.mutate({avatar_color: key})}
                    className={cn(
                      'rounded-full ring-offset-2 ring-offset-background transition',
                      agent.avatar_color === key ? 'ring-2 ring-primary' : 'hover:opacity-80',
                    )}
                  >
                    <AgentAvatar icon={agent.avatar_icon} color={key} className="size-5" />
                  </button>
                ))}
              </div>
              <Button
                size="sm"
                className="w-full"
                disabled={!name.trim() || patch.isPending}
                onClick={() => patch.mutate({name: name.trim()})}
              >
                {t('common:save')}
              </Button>
            </div>,
          )}

          {row(
            'model',
            t('panel.model'),
            modelLabel,
            <Select
              value={agent.model_id || ''}
              onValueChange={(value) => patch.mutate({model_id: value})}
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder={t('modelSelectPlaceholder')} />
              </SelectTrigger>
              <SelectContent>
                {chatModels.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.provider} / {m.model_name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>,
          )}

          {row(
            'temperature',
            t('panel.temperature'),
            agent.temperature ?? 0.7,
            <div className="space-y-2 px-2 pb-1 pt-2">
              <Slider
                defaultValue={[agent.temperature ?? 0.7]}
                onValueChange={([v]) => setTemperatureView(v)}
                onValueCommit={([v]) => patch.mutate({temperature: v})}
                min={0}
                max={2}
                step={0.1}
              />
              <div className="flex items-baseline justify-between text-[11px] text-muted-foreground">
                <span>{t('temperatureExact')} 0</span>
                <span className="font-medium tabular-nums text-foreground">
                  {temperatureView.toFixed(1)}
                </span>
                <span>2 {t('temperatureCreative')}</span>
              </div>
            </div>,
          )}

          {row(
            'maxSteps',
            t('panel.maxSteps'),
            agent.max_steps ?? 10,
            <div className="space-y-2 px-2 pb-1 pt-2">
              <Slider
                defaultValue={[agent.max_steps ?? 10]}
                onValueChange={([v]) => setMaxStepsView(v)}
                onValueCommit={([v]) => patch.mutate({max_steps: v})}
                min={10}
                max={150}
                step={1}
              />
              <div className="flex items-baseline justify-between text-[11px] text-muted-foreground">
                <span className="tabular-nums">10</span>
                <span className="font-medium tabular-nums text-foreground">{maxStepsView}</span>
                <span className="tabular-nums">150</span>
              </div>
            </div>,
          )}

          {row(
            'ragMode',
            t('panel.ragMode'),
            agent.rag_mode === 'disabled' ? t('ragModeDisabled') : t('ragModeAuto'),
            <Select
              value={agent.rag_mode || 'auto'}
              onValueChange={(value) => patch.mutate({rag_mode: value})}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">{t('ragModeAuto')}</SelectItem>
                <SelectItem value="disabled">{t('ragModeDisabled')}</SelectItem>
              </SelectContent>
            </Select>,
          )}

          {/* 启用开关 — 直接操作，不展开 */}
          <div className="flex items-center px-2 py-2 text-[13px]">
            <span>{t('panel.enabled')}</span>
            <Switch
              className="ml-auto"
              size="sm"
              checked={!!agent.enabled}
              disabled={agent.is_default === 1}
              onCheckedChange={(checked) => patch.mutate({enabled: checked ? 1 : 0})}
            />
          </div>
        </section>

        <section className="space-y-0.5">
          <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">
            {t('panel.sectionMemory')}
          </p>

          {/* 提示词 — 点击进入独立页（阅读 / 编辑） */}
          <button
            type="button"
            onClick={() => setShowPrompt(true)}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[13px] transition-colors hover:bg-black/5 dark:hover:bg-white/5"
          >
            <span className="shrink-0">{t('panel.prompt')}</span>
            <span className="ml-auto min-w-0 truncate text-right text-xs text-muted-foreground">
              {agent.system_prompt ? t('panel.promptSet') : t('panel.promptEmpty')}
            </span>
            <ChevronRight size={14} className="shrink-0 text-muted-foreground/60" />
          </button>

          {/* 记忆 — 点击进入独立页（阅读 / 编辑，写入用户 × Agent 的语义记忆） */}
          <button
            type="button"
            onClick={() => setShowMemory(true)}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[13px] transition-colors hover:bg-black/5 dark:hover:bg-white/5"
          >
            <span className="shrink-0">{t('panel.memory')}</span>
            <span className="ml-auto min-w-0 truncate text-right text-xs text-muted-foreground">
              {memory?.exists
                ? t('panel.memoryChars', {n: memory.content.length})
                : t('panel.memoryEmpty')}
            </span>
            <ChevronRight size={14} className="shrink-0 text-muted-foreground/60" />
          </button>

          {/* 技能 — 点击进入独立选择页（全选 / 反选 / 清空） */}
          <button
            type="button"
            onClick={() => setShowSkills(true)}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[13px] transition-colors hover:bg-black/5 dark:hover:bg-white/5"
          >
            <span className="shrink-0">{t('panel.skills')}</span>
            <span className="ml-auto min-w-0 truncate text-right text-xs text-muted-foreground">
              {t('panel.count', {n: boundSkills.length})}
            </span>
            <ChevronRight size={14} className="shrink-0 text-muted-foreground/60" />
          </button>

          {row(
            'kb',
            t('panel.kb'),
            kbLabel,
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => saveKb.mutate(null)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-black/5 dark:hover:bg-white/5',
                  !agent.kb_id && 'font-medium text-foreground',
                )}
              >
                {t('noKb')}
              </button>
              {(kbs ?? []).map((k) => (
                <button
                  key={k.id}
                  type="button"
                  onClick={() => saveKb.mutate(k.id)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-black/5 dark:hover:bg-white/5',
                    agent.kb_id === k.id && 'font-medium text-foreground',
                  )}
                >
                  <span className="truncate">{k.name}</span>
                </button>
              ))}
              {(kbs ?? []).length === 0 && (
                <p className="flex items-center gap-1.5 px-2 py-1.5 text-xs text-muted-foreground">
                  <Puzzle size={12} />
                  {t('panel.none')}
                </p>
              )}
            </div>,
          )}
        </section>

        {patch.isError && (
          <p className="px-2 text-xs text-destructive">{(patch.error as Error).message}</p>
        )}
      </div>
    </div>
  );
}