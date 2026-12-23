import {useMemo, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Check, ChevronRight, Puzzle} from 'lucide-react';

import {api} from '@/api/client';
import {useAuth} from '@/hooks/use-auth';
import {AgentPromptPanel} from './AgentPromptPanel';
import {AgentMemoryPanel} from './AgentMemoryPanel';
import type {AgentCardInstance} from './cards/types';
import {AgentAvatar} from '@/components/agent-avatar';
import {AgentAvatarPicker} from '@/components/agent-avatar-picker';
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

/**
 * Agent 级语音配置（对应 agents.voice_config 列）。
 *
 * 只放"行为与音色偏好"，不包含任何密钥；密钥与端点仍归属模型配置页的 model_configs。
 */
export interface PanelVoiceConfig {
  /** 是否开启语音对话 */
  enabled?: boolean;
  /** 音色 ID，覆盖模型配置里的默认音色 */
  voice_id?: string | null;
  /** 语速倍率，1 为原速 */
  speed?: number | null;
  /** 识别语言，如 zh-CN */
  locale?: string | null;
  /** 风格指令（部分 TTS 支持） */
  style?: string | null;
}

/** 侧边栏编辑区读到的 Agent 形状（字段与 PATCH /agents/:id 对齐） */
export interface PanelAgent {
  id: string;
  name: string;
  /** 默认工作区（个人主页绝对路径）—— 侧栏会话分组用它区分 Agent 会话与外部工作区 */
  workspace?: string;
  avatar_icon?: string;
  avatar_color?: string;
  system_prompt?: string;
  model_id?: string;
  temperature?: number;
  max_steps?: number;
  rag_mode?: string;
  kb_id?: string | null;
  enabled?: boolean;
  is_default?: number;
  /** 归属用户 id；null/缺省 = 系统全局 Agent */
  owner_id?: string | null;
  /** 是否共享（1=共享，0=私有） */
  is_shared?: number;
  /** 当前登录用户是否为归属人（后端派生） */
  is_owner?: boolean;
  /** 语音识别（ASR）模型，null 表示继承全局默认 */
  voice_asr_model_id?: string | null;
  /** 语音合成（TTS）模型，null 表示继承全局默认 */
  voice_tts_model_id?: string | null;
  /** Agent 级语音配置（服务端同时给了解析后的 `voice` 和原始 `voice_config`，两者都兼容） */
  voice_config?: PanelVoiceConfig | string | null;
  /** `voice_config` 解析后的对象（服务端 withLlm 填充），优先使用 */
  voice?: PanelVoiceConfig | null;
  /** 首页自定义卡片实例（服务端由 `card_config` 解析而来），顺序即展示顺序 */
  cards?: AgentCardInstance[];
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

/** GET /agents/:id/mcp-servers 的返回形状 */
interface AgentMcpBindings {
  /** true = 已显式绑定子集；false = 未绑定，可见全部 */
  bound: boolean;
  ids: string[];
  servers: { id: string; name: string; enabled: boolean }[];
}

/**
 * 解析 `agent.voice_config`。
 *
 * 服务端列是字符串（历史数据），也可能已是对象；脏数据一律退化为空配置，
 * 语音只是增强能力，配置坏了不应该影响其他设置项。
 */
function parsePanelVoiceConfig(raw: PanelVoiceConfig | string | null | undefined): PanelVoiceConfig {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as PanelVoiceConfig) : {};
    } catch {
      return {};
    }
  }
  return raw;
}

type RowKey =
  | 'name'
  | 'model'
  | 'temperature'
  | 'maxSteps'
  | 'ragMode'
  | 'kb'
  | 'mcp'
  | 'voiceAsr'
  | 'voiceTts'
  | 'voiceTimbre';

interface AgentSettingsPanelProps {
  agent: PanelAgent;
  onBack: () => void;
}

/**
 * 侧边栏内的 Agent 编辑区。
 *
 * 与独立配置页字段一致（名称 / 头像 / 提示词 / 模型 / 温度 / 步数 / 检索模式 / 知识库），
 * 技能与工具为环境级配置、不在此处编辑，但改成侧边栏形态：分组 + 「标签 — 当前值 ›」行，点行就地展开控件，
 * 贴合窄栏的操作习惯。
 */
export function AgentSettingsPanel({agent, onBack}: AgentSettingsPanelProps) {
  const {t} = useTranslation('agents');
  const {user} = useAuth();
  const queryClient = useQueryClient();
  // 可写：admin 管所有，私有 Agent 仅归属人；系统全局仅 admin
  const canWrite = (user as {role?: string} | null)?.role === 'admin' || agent.is_owner === true;
  // 系统全局 Agent（无归属人）不提供共享开关，仅归属订阅式 Agent 可设
  const isSystemAgent = agent.owner_id == null;
  const [openRow, setOpenRow] = useState<RowKey | null>(null);
  // 提示词与技能都不在行内展开，点行进独立页
  const [showPrompt, setShowPrompt] = useState(false);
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
  const {data: mcpBindings} = useQuery<AgentMcpBindings>({
    queryKey: ['agent-mcp-servers', agent.id],
    queryFn: () => api(`/agents/${agent.id}/mcp-servers`),
    staleTime: 30_000,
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

  // MCP 可见范围整体覆盖（PUT 全量 ids）；空数组 = 不限制 = 全部可见
  const saveMcp = useMutation({
    mutationFn: (ids: string[]) =>
      api(`/agents/${agent.id}/mcp-servers`, {
        method: 'PUT',
        body: JSON.stringify({ids}),
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({queryKey: ['agent-mcp-servers', agent.id]}),
  });

  const chatModels = useMemo(
    () => (models ?? []).filter((m) => m.model_type === 'chat'),
    [models],
  );
  const asrModels = useMemo(
    () => (models ?? []).filter((m) => m.model_type === 'asr'),
    [models],
  );
  const ttsModels = useMemo(
    () => (models ?? []).filter((m) => m.model_type === 'tts'),
    [models],
  );
  // 语音配置整体落库（PATCH 覆盖整列），因此每次提交都要带上当前完整对象
  const voiceConfig = agent.voice ?? parsePanelVoiceConfig(agent.voice_config);
  const saveVoice = (next: PanelVoiceConfig) =>
    patch.mutate({voice_config: {...voiceConfig, ...next}});
  const voiceModelName = (id: string | null | undefined, list: ModelItem[]) => {
    if (!id) return t('panel.voiceInherit');
    const hit = list.find((m) => m.id === id);
    return hit ? `${hit.provider} / ${hit.model_name}` : t('panel.voiceInherit');
  };
  // 开关打开但没有可用的语音模型时给出明确提示，避免用户以为功能坏了
  const voiceIncomplete =
    !!voiceConfig.enabled && (asrModels.length === 0 || ttsModels.length === 0);

  const modelLabel =
    chatModels.find((m) => m.id === agent.model_id)?.model_name ??
    (chatModels.length ? t('modelSelectPlaceholder') : t('noModelAvailable'));
  const kbLabel = (kbs ?? []).find((k) => k.id === agent.kb_id)?.name ?? t('panel.none');

  // MCP 可见范围：bound=false 表示没绑定过 = 该 Agent 可见全部 server
  const mcpServers = mcpBindings?.servers ?? [];
  const mcpBound = mcpBindings?.bound === true;
  const mcpChecked = (id: string) => !mcpBound || (mcpBindings?.ids ?? []).includes(id);
  const mcpLabel = !mcpServers.length
    ? t('panel.none')
    : mcpBound
      ? t('panel.mcpPartial', { n: mcpBindings?.ids.length ?? 0, total: mcpServers.length })
      : t('panel.mcpAll');
  // 勾满或勾空都折算成「不限制」（空数组），服务端据此恢复默认全可见
  const toggleMcp = (id: string) => {
    if (!canWrite) return;
    const next = mcpServers
      .filter((s) => (s.id === id ? !mcpChecked(s.id) : mcpChecked(s.id)))
      .map((s) => s.id);
    saveMcp.mutate(next.length === mcpServers.length ? [] : next);
  };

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
        onClick={() => canWrite && toggleRow(key)}
        disabled={!canWrite}
        className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[13px] transition-colors hover:bg-black/5 dark:hover:bg-white/5 disabled:cursor-default disabled:opacity-60"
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

  if (showPrompt) {
    return (
      <AgentPromptPanel
        agentId={agent.id}
        agentName={agent.name}
        prompt={agent.system_prompt ?? ''}
        onBack={() => setShowPrompt(false)}
        readOnly={!canWrite}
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
                disabled={!canWrite}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && name.trim()) patch.mutate({name: name.trim()});
                }}
              />
              {/* 头像图标与配色 — 与首页头部点击头像的弹窗共用同一组件，此处点击即保存 */}
              <AgentAvatarPicker
                icon={agent.avatar_icon}
                color={agent.avatar_color}
                disabled={!canWrite}
                preview={false}
                onChange={(draft) =>
                  patch.mutate({avatar_icon: draft.icon, avatar_color: draft.color})
                }
              />
              <Button
                size="sm"
                className="w-full"
                disabled={!canWrite || !name.trim() || patch.isPending}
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
              disabled={!canWrite}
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
                disabled={!canWrite}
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
                disabled={!canWrite}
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
              disabled={!canWrite}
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

          {/* 共享开关 — 系统全局 Agent（owner_id 为空）不展示，语义与原侧栏编辑弹窗一致 */}
          {!isSystemAgent && (
            <div className="flex items-center px-2 py-2 text-[13px]">
              <span>{t('sharedToMembers')}</span>
              <Switch
                className="ml-auto"
                size="sm"
                checked={agent.is_shared === 1}
                disabled={!canWrite}
                onCheckedChange={(checked) => patch.mutate({is_shared: checked ? 1 : 0})}
              />
            </div>
          )}

          {/* 启用开关 — 直接操作，不展开 */}
          <div className="flex items-center px-2 py-2 text-[13px]">
            <span>{t('panel.enabled')}</span>
            <Switch
              className="ml-auto"
              size="sm"
              checked={!!agent.enabled}
              disabled={!canWrite || agent.is_default === 1}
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

          {row(
            'kb',
            t('panel.kb'),
            kbLabel,
            <div className="space-y-1">
              <button
                type="button"
                disabled={!canWrite}
                onClick={() => canWrite && saveKb.mutate(null)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-black/5 dark:hover:bg-white/5 disabled:cursor-default',
                  !agent.kb_id && 'font-medium text-foreground',
                )}
              >
                {t('noKb')}
              </button>
              {(kbs ?? []).map((k) => (
                <button
                  key={k.id}
                  type="button"
                  disabled={!canWrite}
                  onClick={() => canWrite && saveKb.mutate(k.id)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-black/5 dark:hover:bg-white/5 disabled:cursor-default',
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

          {row(
            'mcp',
            t('panel.mcp'),
            mcpLabel,
            <div className="space-y-1">
              <button
                type="button"
                disabled={!canWrite}
                onClick={() => canWrite && saveMcp.mutate([])}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-black/5 dark:hover:bg-white/5 disabled:cursor-default',
                  !mcpBound && 'font-medium text-foreground',
                )}
              >
                {t('panel.mcpAllOption')}
              </button>
              {mcpServers.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  disabled={!canWrite}
                  onClick={() => toggleMcp(s.id)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-black/5 dark:hover:bg-white/5 disabled:cursor-default',
                    mcpChecked(s.id) && 'font-medium text-foreground',
                  )}
                >
                  <Check
                    size={12}
                    className={cn(
                      'shrink-0',
                      mcpChecked(s.id) ? 'text-foreground' : 'text-transparent',
                    )}
                  />
                  <span className="truncate">{s.name}</span>
                  {!s.enabled && (
                    <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">
                      {t('panel.mcpDisabled')}
                    </span>
                  )}
                </button>
              ))}
              {mcpServers.length === 0 && (
                <p className="flex items-center gap-1.5 px-2 py-1.5 text-xs text-muted-foreground">
                  <Puzzle size={12} />
                  {t('panel.mcpEmpty')}
                </p>
              )}
            </div>,
          )}
        </section>

        <section className="space-y-0.5">
          <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">
            {t('panel.sectionVoice')}
          </p>

          {/* 语音对话总开关 — 直接操作，不展开 */}
          <div className="flex items-center px-2 py-2 text-[13px]">
            <span>{t('panel.voiceEnabled')}</span>
            <Switch
              className="ml-auto"
              size="sm"
              checked={!!voiceConfig.enabled}
              disabled={!canWrite}
              onCheckedChange={(checked) => saveVoice({enabled: checked})}
            />
          </div>

          {voiceIncomplete && (
            <p className="px-2 pb-1 text-[11px] text-amber-600 dark:text-amber-500">
              {t('panel.voiceIncomplete')}
            </p>
          )}

          {/* ASR 模型 — 留空则继承全局默认 */}
          {row(
            'voiceAsr',
            t('panel.voiceAsr'),
            voiceModelName(agent.voice_asr_model_id, asrModels),
            <Select
              value={agent.voice_asr_model_id || 'inherit'}
              disabled={!canWrite}
              onValueChange={(value) =>
                patch.mutate({voice_asr_model_id: value === 'inherit' ? null : value})
              }
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="inherit">{t('panel.voiceInherit')}</SelectItem>
                {asrModels.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.provider} / {m.model_name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>,
          )}

          {/* TTS 模型 — 留空则继承全局默认 */}
          {row(
            'voiceTts',
            t('panel.voiceTts'),
            voiceModelName(agent.voice_tts_model_id, ttsModels),
            <Select
              value={agent.voice_tts_model_id || 'inherit'}
              disabled={!canWrite}
              onValueChange={(value) =>
                patch.mutate({voice_tts_model_id: value === 'inherit' ? null : value})
              }
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="inherit">{t('panel.voiceInherit')}</SelectItem>
                {ttsModels.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.provider} / {m.model_name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>,
          )}

          {/* 音色 — 覆盖 TTS 模型的默认音色，失焦即保存 */}
          {row(
            'voiceTimbre',
            t('panel.voiceTimbre'),
            voiceConfig.voice_id || t('panel.voiceInherit'),
            <div className="space-y-1.5">
              <Input
                defaultValue={voiceConfig.voice_id ?? ''}
                disabled={!canWrite}
                placeholder={t('panel.voiceTimbrePlaceholder')}
                onBlur={(e) => {
                  const next = e.target.value.trim();
                  if (next !== (voiceConfig.voice_id ?? '')) {
                    saveVoice({voice_id: next || null});
                  }
                }}
              />
              <p className="text-[11px] text-muted-foreground">
                {t('panel.voiceTimbreHint')}
              </p>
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