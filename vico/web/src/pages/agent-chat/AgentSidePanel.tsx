import {useState} from 'react';
import {useTranslation} from 'react-i18next';
import {useQuery} from '@tanstack/react-query';
import {FolderTree, Home, MessagesSquare, PanelRight} from 'lucide-react';

import {api} from '@/api/client';
import {Button} from '@/components/ui/button';
import {useResizableWidth} from '@/hooks/use-resizable-width';
import {cn} from '@/lib/utils';

import {AgentFilesTab} from './AgentFilesTab';
import {AgentHomeTab} from './AgentHomeTab';
import {AgentSettingsPanel, type PanelAgent} from './AgentSettingsPanel';
import {AgentThreadsTab} from './AgentThreadsTab';

interface ThreadItem {
  id: string;
  title?: string | null;
  updatedAt: number;
}

type PanelTab = 'home' | 'threads' | 'files';

interface AgentSidePanelProps {
  agentId: string;
  activeThreadId?: string;
  /** 收起面板 —— 与 `/chat` 面板头部的同一个开关语义，由页面持久化展开态 */
  onClose?: () => void;
}

/**
 * Agent 对话页专属的右侧面板。
 *
 * 与 `/chat` 的 ChatSidebar（文件树 / 终端）完全独立：顶部是固定的三个页签，
 * - 首页：Agent 基础信息 + 齿轮进入编辑（字段与独立配置页一致，改为侧栏布局）
 * - 会话记录：该 Agent 参与的全部会话
 * - 文件：浏览该 Agent 的个人主页 `~/vico/agents/{id}`（固定根，不受会话 workspace 影响）
 */
export function AgentSidePanel({agentId, activeThreadId, onClose}: AgentSidePanelProps) {
  const {t} = useTranslation('agents');
  const [tab, setTab] = useState<PanelTab>('home');
  const [editing, setEditing] = useState(false);

  const {width, dragging, onPointerDown} = useResizableWidth({
    storageKey: 'agent_side_panel_width',
    defaultWidth: 320,
    minWidth: 280,
    maxWidth: 480,
  });

  const {data: agent, isLoading} = useQuery<PanelAgent>({
    queryKey: ['agent', agentId],
    queryFn: () => api(`/agents/${agentId}`),
    enabled: !!agentId,
  });

  const {data: mainThread} = useQuery<{threadId: string}>({
    queryKey: ['agent', agentId, 'main-thread'],
    queryFn: () => api(`/agents/${agentId}/main-thread`),
    enabled: !!agentId,
    staleTime: Infinity,
  });

  const {data: threads} = useQuery<ThreadItem[]>({
    queryKey: ['agent', agentId, 'threads'],
    queryFn: () => api(`/threads?agent_id=${encodeURIComponent(agentId)}`),
    enabled: !!agentId,
  });

  // 头部副标题取最近一次会话标题
  const subtitle = threads?.[0]?.title ?? undefined;

  const tabs: {key: PanelTab; label: string; icon: typeof Home}[] = [
    {key: 'home', label: t('panel.tabHome'), icon: Home},
    {key: 'threads', label: t('panel.tabThreads'), icon: MessagesSquare},
    {key: 'files', label: t('panel.tabFiles'), icon: FolderTree},
  ];

  return (
    <div className="relative flex h-full shrink-0 border-l bg-background" style={{width}}>
      {/* 拖拽调宽 */}
      <div
        onPointerDown={onPointerDown}
        className={cn(
          'absolute inset-y-0 -left-0.5 z-10 w-1 cursor-col-resize transition-colors hover:bg-border',
          dragging && 'bg-border',
        )}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* 固定页签栏 */}
        <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
          {tabs.map(({key, label, icon: Icon}) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setTab(key);
                setEditing(false);
              }}
              className={cn(
                'flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs transition-colors',
                tab === key && !editing
                  ? 'bg-black/5 font-medium text-foreground dark:bg-white/10'
                  : 'text-muted-foreground hover:bg-black/5 dark:hover:bg-white/5',
              )}
            >
              <Icon className="size-3.5" />
              {label}
            </button>
          ))}
          {/* 收起面板 — 与 /chat 的 ChatSidebar 头部同一位置、同一图标 */}
          {onClose && (
            <Button
              size="icon"
              variant="ghost"
              title="收起右侧面板"
              onClick={onClose}
              className="ml-auto size-7"
            >
              <PanelRight className="size-4" />
            </Button>
          )}
        </div>

        <div className="min-h-0 flex-1">
          {isLoading || !agent ? (
            <div className="space-y-2 p-3">
              <div className="h-14 animate-pulse rounded-lg bg-muted" />
              <div className="h-24 animate-pulse rounded-lg bg-muted" />
            </div>
          ) : editing ? (
            <AgentSettingsPanel agent={agent} onBack={() => setEditing(false)} />
          ) : tab === 'home' ? (
            <AgentHomeTab agent={agent} subtitle={subtitle} onEdit={() => setEditing(true)} />
          ) : tab === 'files' ? (
            <div className="flex h-full min-h-0 flex-col">
              <AgentFilesTab agentId={agentId} />
            </div>
          ) : (
            <AgentThreadsTab
              agentId={agentId}
              agentWorkspace={agent.workspace}
              activeThreadId={activeThreadId}
              mainThreadId={mainThread?.threadId}
            />
          )}
        </div>
      </div>
    </div>
  );
}