// 1. React
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

// 2. 第三方
import { Bot, ChevronDown, Folder, MessageSquarePlus, Search } from 'lucide-react';

// 3. UI / 子组件
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/**
 * 会话选择器的一行数据。
 *
 * `/threads`（以及 `/threads?agent_id=`）返回的 Thread 已包含这些字段，
 * 这里只声明 UI 用得到的部分，调用方可按需多带字段。
 */
export interface ThreadPickerItem {
  id: string;
  title?: string | null;
  updatedAt?: number;
  agentId?: string | null;
  metadata?: { workspace?: string; [key: string]: unknown } | null;
}

/** 未绑定工作区的分组 key（空串，避免和真实路径冲突） */
export const UNGROUPED_WORKSPACE = '';

/** 路径比较前归一化：去掉末尾斜杠、合并重复斜杠 */
function normalizePath(path: string): string {
  return path.replace(/\/+/g, '/').replace(/\/+$/, '');
}

/** 展示用名称 — 取路径末段，未绑定返回空串由调用方兜底文案 */
function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * 取会话绑定的工作区；空白、非字符串、或等于 Agent 自身主页时视为未绑定。
 *
 * `agentWorkspace` 是该 Agent 的默认主页（`~/vico/agents/{id}`），后端建会话时会
 * 兜底写入，语义上仍是「Agent 自己的会话」，所以不单独成组。
 */
export function threadWorkspaceOf(
  thread: ThreadPickerItem,
  agentWorkspace?: string,
): string {
  const raw = thread.metadata?.workspace;
  if (typeof raw !== 'string') return UNGROUPED_WORKSPACE;
  const path = raw.trim();
  if (!path) return UNGROUPED_WORKSPACE;
  if (agentWorkspace && normalizePath(path) === normalizePath(agentWorkspace)) {
    return UNGROUPED_WORKSPACE;
  }
  return path;
}

interface WorkspaceGroup {
  key: string;
  label: string;
  threads: ThreadPickerItem[];
}

export interface ThreadPickerProps {
  threads: ThreadPickerItem[];
  /** 当前选中的会话 — 用于高亮、打开时对齐分组、触发按钮文案 */
  activeThreadId?: string;
  /** Agent 自身主页工作区，等于它归入未绑定组 */
  agentWorkspace?: string;
  /** 未绑定分组的标题 */
  ungroupedLabel: string;
  /** 分组内没有会话时的提示 */
  emptyText: string;
  /** 会话没有标题时的兜底文案 */
  untitledLabel: string;
  /** 选中某个会话（本组件不做导航，由调用方决定） */
  onSelect: (thread: ThreadPickerItem) => void;
  /** 列表项标题的自定义渲染，默认取 title / untitledLabel */
  resolveTitle?: (thread: ThreadPickerItem) => ReactNode;
  /** 列表项右侧的补充信息（如所属 Agent 名） */
  renderMeta?: (thread: ThreadPickerItem) => ReactNode;
  /** 底部「新建会话」；不传则不渲染这一栏 */
  onCreate?: () => void;
  creating?: boolean;
  createLabel?: string;
  /** 是否显示搜索框 — 会话多时（如全局列表）建议开启 */
  searchable?: boolean;
  searchPlaceholder?: string;
  /** 触发元素，需能接收 ref（Button / 自定义按钮） */
  trigger: ReactNode;
  /**
   * 不使用浮层（Portal），改为在触发器下方就地展开。
   *
   * Radix Popover 的浮层挂在 document.body 上，放进 Radix Dialog 后会被弹窗的
   * 焦点陷阱与 body 指针事件锁影响（点开无反应）；弹窗内的表单场景用这个模式，
   * 视觉与浮层版一致。
   */
  inline?: boolean;
  /** 弹出层宽度类名 */
  className?: string;
}

/**
 * 会话选择器（工作区分组 tab + 会话列表）。
 *
 * `/chat` 之外的会话入口统一用它，保证 Agent 对话页顶栏的会话切换器、定时任务
 * 「投递到已有会话」等处的交互与视觉一致。
 */
export function ThreadPicker({
  threads,
  activeThreadId,
  agentWorkspace,
  ungroupedLabel,
  emptyText,
  untitledLabel,
  onSelect,
  resolveTitle,
  renderMeta,
  onCreate,
  creating,
  createLabel,
  searchable,
  searchPlaceholder,
  trigger,
  inline,
  className,
}: ThreadPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const tabStripRef = useRef<HTMLDivElement | null>(null);

  // 每次打开都清空搜索，避免上次的过滤条件残留
  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const keyword = query.trim().toLowerCase();

  const groups = useMemo<WorkspaceGroup[]>(() => {
    const visible = keyword
      ? threads.filter((thread) => (thread.title ?? '').toLowerCase().includes(keyword))
      : threads;

    const map = new Map<string, ThreadPickerItem[]>();
    for (const thread of visible) {
      const key = threadWorkspaceOf(thread, agentWorkspace);
      const bucket = map.get(key);
      if (bucket) bucket.push(thread);
      else map.set(key, [thread]);
    }

    const result: WorkspaceGroup[] = [];
    // 未绑定组恒存在，即使当前没有会话，也保证有一个可落脚的 tab
    result.push({
      key: UNGROUPED_WORKSPACE,
      label: ungroupedLabel,
      threads: map.get(UNGROUPED_WORKSPACE) ?? [],
    });
    for (const [key, list] of map) {
      if (key === UNGROUPED_WORKSPACE) continue;
      result.push({ key, label: basename(key), threads: list });
    }
    return result;
  }, [threads, keyword, ungroupedLabel, agentWorkspace]);

  // 当前会话所在的分组 — 打开面板时对齐到它
  const activeGroupKey = useMemo(() => {
    const current = threads.find((thread) => thread.id === activeThreadId);
    return current ? threadWorkspaceOf(current, agentWorkspace) : UNGROUPED_WORKSPACE;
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

  // 就地模式没有 Radix 的 DismissableLayer，自己兜一层「点外面 / Esc 收起」
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!inline || !open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [inline, open]);

  const pick = (thread: ThreadPickerItem) => {
    setOpen(false);
    onSelect(thread);
  };

  const labelOf = (thread: ThreadPickerItem): ReactNode =>
    resolveTitle ? resolveTitle(thread) : thread.title?.trim() || untitledLabel;

  const panel = (
    <>
        {/* tab 条 — 工作区分组，可横向滚动 / 滑动 */}
        <div
          ref={tabStripRef}
          data-slot="thread-picker-tabs"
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
                {group.key ? (
                  <Folder className="size-3.5 shrink-0" />
                ) : (
                  <Bot className="size-3.5 shrink-0" />
                )}
                <span className="max-w-32 truncate">{group.label}</span>
                <span className="text-muted-foreground/70 tabular-nums">
                  {group.threads.length}
                </span>
              </button>
            );
          })}
        </div>

        {/* 搜索 — 会话多的时候按标题过滤 */}
        {searchable && (
          <div className="border-b p-1.5">
            <div className="relative">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={searchPlaceholder}
                className="h-7 rounded-md px-2 pl-7 text-xs md:text-xs"
              />
            </div>
          </div>
        )}

        {/* 当前 tab 下的会话列表 */}
        <div className="max-h-80 overflow-y-auto p-1">
          {activeGroup && activeGroup.threads.length > 0 ? (
            activeGroup.threads.map((thread) => {
              const isActive = thread.id === activeThreadId;
              return (
                <button
                  key={thread.id}
                  type="button"
                  onClick={() => pick(thread)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                    isActive ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50',
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{labelOf(thread)}</span>
                  {renderMeta?.(thread)}
                </button>
              );
            })
          ) : (
            <p className="text-muted-foreground px-2 py-3 text-xs">{emptyText}</p>
          )}
        </div>

        {/* 新建会话 */}
        {onCreate && (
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
              {createLabel}
            </button>
          </div>
        )}
    </>
  );

  // 就地展开 — 弹窗内使用，避免 Portal 与 Dialog 的焦点 / 指针事件冲突
  if (inline) {
    return (
      <div ref={wrapperRef} className="relative">
        <div className="contents" onClick={() => setOpen((value) => !value)}>
          {trigger}
        </div>
        {open && (
          <div
            data-slot="thread-picker-panel"
            className={cn(
              // 向上展开 + 左对齐：避免撑开弹窗高度，也不容易被 DialogContent 的
              // overflow-y-auto 裁掉底部
              'border-border bg-popover text-popover-foreground absolute bottom-full left-0 z-50 mb-1 w-72 overflow-hidden rounded-xl border shadow-md',
              className,
            )}
          >
            {panel}
          </div>
        )}
      </div>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        className={cn('w-72 overflow-hidden rounded-xl p-0', className)}
      >
        {panel}
      </PopoverContent>
    </Popover>
  );
}

/**
 * 表单场景（定时任务「投递到已有会话」等）的触发按钮。
 *
 * 尺寸、圆角、边框沿用 Select 触发器的观感，内部结构与 Agent 页顶栏的会话切换器
 * 一致：图标 + 会话标题 + 下拉箭头。
 */
export function ThreadPickerTrigger({
  label,
  placeholder,
  title,
  invalid,
  icon,
}: {
  label?: ReactNode;
  /** 无选中值时展示的占位文案 */
  placeholder?: string;
  title?: string;
  invalid?: boolean;
  icon?: ReactNode;
}) {
  const empty = !label;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      title={title}
      aria-invalid={invalid || undefined}
      className="h-8 w-full justify-start gap-1.5 px-3 font-normal"
    >
      {icon ?? <Bot className="text-muted-foreground size-4 shrink-0" />}
      <span className={cn('min-w-0 flex-1 truncate text-left', empty && 'text-muted-foreground')}>
        {empty ? placeholder : label}
      </span>
      <ChevronDown className="text-muted-foreground size-3 shrink-0 opacity-60" />
    </Button>
  );
}
