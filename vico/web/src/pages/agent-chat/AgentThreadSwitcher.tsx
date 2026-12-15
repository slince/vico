// 1. React
import { useEffect, useMemo, useRef, useState } from 'react';

// 2. 第三方
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Bot, ChevronDown, Folder, MessageSquarePlus, SlidersHorizontal } from 'lucide-react';

// 3. UI / 子组件
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/** 会话摘要 — /threads?agent_id= 返回的关键字段（其余字段此处不用） */
export interface AgentThreadSummary {
  id: string;
  title: string | null;
  updatedAt?: number;
  metadata?: { workspace?: string; [key: string]: unknown } | null;
}

interface AgentThreadSwitcherProps {
  /** 所属 Agent，用于拼「Agent 会话」路由 */
  agentId: string;
  /**
   * 该 Agent 的默认工作区（个人主页 `~/vico/agents/{id}`）。
   *
   * 后端创建会话时会兜底写入这个路径，语义上仍是「Agent 自己的会话」，
   * 因此与它相同的 workspace 不单独成 tab，统一归入「Agent 会话」。
   */
  agentWorkspace?: string;
  /** 主对话 id — 它的路由是 /agents/:id（不带 /t/:threadId） */
  mainThreadId?: string;
  /** 当前正在看的会话 */
  activeThreadId?: string;
  threads: AgentThreadSummary[];
  /** 新建会话进行中 */
  creating?: boolean;
  onCreate: () => void;
}

/** 未绑定工作区的分组 key（空串，避免和真实路径冲突） */
const UNGROUPED_KEY = '';

/** 路径比较前归一化：去掉末尾斜杠、合并重复斜杠 */
function normalizePath(path: string): string {
  return path.replace(/\/+/g, '/').replace(/\/+$/, '');
}

/** 取会话绑定的工作区；空白、非字符串、或等于 Agent 自身主页时视为未绑定 */
function workspaceOf(thread: AgentThreadSummary, agentWorkspace?: string): string {
  const raw = thread.metadata?.workspace;
  if (typeof raw !== 'string') return UNGROUPED_KEY;
  const path = raw.trim();
  if (!path) return UNGROUPED_KEY;
  if (agentWorkspace && normalizePath(path) === normalizePath(agentWorkspace)) return UNGROUPED_KEY;
  return path;
}

/** 展示用名称 — 取路径末段，未绑定返回空串由调用方兜底文案 */
function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

interface WorkspaceGroup {
  key: string;
  label: string;
  threads: AgentThreadSummary[];
}

/**
 * Agent 对话页顶部的会话切换器。
 *
 * 按会话绑定的 workspace 分成多个 tab（未绑定、或绑定到 Agent 自身主页的归入「Agent 会话」），
 * tab 过多时横向滚动 / 滑动切换；tab 下列出该组的会话。
 *
 * 跳转规则：绑定了外部 workspace 的会话属于普通 chat 页（`/chat/:threadId`），
 * 未绑定 / 绑定自身主页的属于 Agent 会话（`/agents/:id` 或 `/agents/:id/t/:threadId`）。
 */
export function AgentThreadSwitcher({
  agentId,
  agentWorkspace,
  mainThreadId,
  activeThreadId,
  threads,
  creating,
  onCreate,
}: AgentThreadSwitcherProps) {
  const { t } = useTranslation(['agents', 'threads']);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const tabStripRef = useRef<HTMLDivElement | null>(null);

  // 分组：未绑定排第一，其余按后端时间序（threads 已按 updatedAt desc）首次出现排列
  const groups = useMemo<WorkspaceGroup[]>(() => {
    const map = new Map<string, AgentThreadSummary[]>();
    for (const thread of threads) {
      const key = workspaceOf(thread, agentWorkspace);
      const bucket = map.get(key);
      if (bucket) bucket.push(thread);
      else map.set(key, [thread]);
    }

    const result: WorkspaceGroup[] = [];
    // 未绑定组恒存在，即使当前没有会话，也保证有一个可落脚的 tab
    result.push({
      key: UNGROUPED_KEY,
      label: t('agents:thread.agentSessions'),
      threads: map.get(UNGROUPED_KEY) ?? [],
    });
    for (const [key, list] of map) {
      if (key === UNGROUPED_KEY) continue;
      result.push({ key, label: basename(key), threads: list });
    }
    return result;
  }, [threads, t, agentWorkspace]);

  // 当前会话所在的分组 — 打开面板时对齐到它
  const activeGroupKey = useMemo(() => {
    const current = threads.find((thread) => thread.id === activeThreadId);
    return current ? workspaceOf(current, agentWorkspace) : UNGROUPED_KEY;
  }, [threads, activeThreadId, agentWorkspace]);

  const [activeKey, setActiveKey] = useState(activeGroupKey);

  useEffect(() => {
    if (open) setActiveKey(activeGroupKey);
  }, [open, activeGroupKey]);

  const activeGroup = groups.find((group) => group.key === activeKey) ?? groups[0];

  // 选中 tab 后把它滚进可视区，避免滑动后不知道停在哪
  const selectKey = (key: string) => {
    setActiveKey(key);
    const strip = tabStripRef.current;
    const el = strip?.querySelector<HTMLElement>(`[data-ws-tab="${CSS.escape(key)}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  };

  const go = (thread: AgentThreadSummary) => {
    setOpen(false);
    if (workspaceOf(thread, agentWorkspace) !== UNGROUPED_KEY) {
      navigate(`/chat/${thread.id}`);
      return;
    }
    navigate(
      thread.id === mainThreadId
        ? `/agents/${agentId}`
        : `/agents/${agentId}/t/${thread.id}`,
    );
  };

  const currentThread = threads.find((thread) => thread.id === activeThreadId);
  const triggerLabel =
    currentThread?.id === mainThreadId
      ? t('agents:thread.main')
      : currentThread?.title || t('agents:thread.current');

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="max-w-56 gap-1 px-2 text-xs">
          <SlidersHorizontal className="size-4 shrink-0" />
          <span className="truncate hidden sm:inline">{triggerLabel}</span>
          <ChevronDown className="size-3 shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} className="w-72 overflow-hidden rounded-xl p-0">
        {/* tab 条 — 工作区分组，可横向滚动 / 滑动 */}
        <div
          ref={tabStripRef}
          data-slot="agent-thread-tabs"
          className="flex snap-x snap-mandatory items-center gap-1 overflow-x-auto border-b px-2 py-1.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          onWheel={(event) => {
            // 桌面端把纵向滚轮转成横向滑动，方便扫过多个工作区
            const strip = event.currentTarget;
            if (strip.scrollWidth <= strip.clientWidth) return;
            if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
            strip.scrollLeft += event.deltaY;
          }}
        >
          {groups.map((group) => {
            const selected = group.key === activeKey;
            return (
              <button
                key={group.key || '__ungrouped__'}
                type="button"
                data-ws-tab={group.key}
                onClick={() => selectKey(group.key)}
                title={group.key || group.label}
                className={cn(
                  'flex h-7 shrink-0 snap-start items-center gap-1.5 rounded-md px-2 text-xs whitespace-nowrap transition-colors',
                  selected
                    ? 'bg-accent text-accent-foreground font-medium'
                    : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                )}
              >
                {group.key ? <Folder className="size-3.5 shrink-0" /> : <Bot className="size-3.5 shrink-0" />}
                <span className="max-w-32 truncate">{group.label}</span>
                <span className="text-muted-foreground/70 tabular-nums">{group.threads.length}</span>
              </button>
            );
          })}
        </div>

        {/* 当前 tab 下的会话列表 */}
        <div className="max-h-80 overflow-y-auto p-1">
          {activeGroup && activeGroup.threads.length > 0 ? (
            activeGroup.threads.map((thread) => {
              const isActive = thread.id === activeThreadId;
              const hasWorkspace = workspaceOf(thread, agentWorkspace) !== UNGROUPED_KEY;
              return (
                <button
                  key={thread.id}
                  type="button"
                  onClick={() => go(thread)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                    isActive ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50',
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {thread.id === mainThreadId
                      ? t('agents:thread.main')
                      : thread.title || t('threads:newChat')}
                  </span>
                  {hasWorkspace && <Folder className="text-muted-foreground size-3 shrink-0" />}
                  {isActive && (
                    <span className="text-muted-foreground shrink-0 text-[10px]">
                      {t('agents:thread.current')}
                    </span>
                  )}
                </button>
              );
            })
          ) : (
            <p className="text-muted-foreground px-2 py-3 text-xs">{t('agents:thread.empty')}</p>
          )}
        </div>

        {/* 新建会话 — 仍落在 Agent 会话（无 workspace）分组 */}
        <div className="border-t p-1">
          <button
            type="button"
            disabled={creating}
            onClick={() => {
              setOpen(false);
              onCreate();
            }}
            className="hover:bg-accent/50 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors disabled:opacity-50"
          >
            <MessageSquarePlus className="size-4" />
            {t('agents:thread.new')}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}