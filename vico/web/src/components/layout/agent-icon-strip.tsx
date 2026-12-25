import {useCallback, useEffect, useRef, useState} from 'react';
import {NavLink, useNavigate} from 'react-router-dom';
import {useTranslation} from 'react-i18next';
import {useQuery} from '@tanstack/react-query';
import {ChevronLeft, ChevronRight, MessagesSquare} from 'lucide-react';

import {api} from '@/api/client';
import {AgentAvatar} from '@/components/agent-avatar';
import {AgentRunningBadge} from '@/components/layout/agent-running-mark';
import {AgentModelBadge, hasUsableModel, type AgentLlmInfo} from '@/components/layout/agent-model-guard';
import {HoverCard, HoverCardContent, HoverCardTrigger} from '@/components/ui/hover-card';
import {formatRelative} from '@/lib/date-format';
import {cn} from '@/lib/utils';

export interface StripAgent {
  id: string;
  name: string;
  avatar_icon?: string | null;
  avatar_color?: string | null;
  /** 服务端解析出的模型信息；缺失 = 该 Agent 未绑定可用模型（头像带会挂角标） */
  llm?: AgentLlmInfo | null;
}

interface AgentIconStripProps {
  agents: StripAgent[];
  /** 当前所在 Agent，用于高亮 */
  activeId?: string;
  /** 是否显示「有会话正在跑」角标（需 runtime 上下文，非对话路由传 false） */
  showRunning?: boolean;
  className?: string;
}

interface AgentThreadItem {
  id: string;
  title?: string | null;
  updatedAt: number;
  messageCount: number;
}

/** 悬浮停留多久后弹出信息卡 */
const HOVER_OPEN_DELAY = 1000;
/** 移开后多久收起，留出把鼠标移进卡片的余量 */
const HOVER_CLOSE_DELAY = 150;

/**
 * 「Agent」菜单折叠态下的横向头像带。
 *
 * 一行铺开全部 Agent 头像，超出部分可左右切换：按住拖拽、滚轮横向滚动、hover 两端箭头翻页。
 * 拖拽后不会误触发跳转（位移超过阈值时拦截 click）；拖拽过程中不弹信息卡。
 */
export function AgentIconStrip({agents, activeId, showRunning = false, className}: AgentIconStripProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef({down: false, startX: 0, startLeft: 0, moved: 0});
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const syncEdges = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setCanLeft(el.scrollLeft > 1);
    setCanRight(max > 1 && el.scrollLeft < max - 1);
  }, []);

  // 头像数量或容器宽度变化时重新计算两端是否还有剩余
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    syncEdges();
    const observer = new ResizeObserver(syncEdges);
    observer.observe(el);
    return () => observer.disconnect();
  }, [agents.length, syncEdges]);

  // 滚轮改为横向位移（React 的 onWheel 是被动监听，无法 preventDefault，这里挂原生非 passive 监听）
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      event.preventDefault();
      el.scrollLeft += event.deltaY || event.deltaX;
    };
    el.addEventListener('wheel', onWheel, {passive: false});
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const scrollPage = (direction: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({left: direction * Math.max(el.clientWidth * 0.8, 48), behavior: 'smooth'});
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollerRef.current;
    if (!el || el.scrollWidth <= el.clientWidth || event.button !== 0) return;
    dragRef.current = {down: true, startX: event.clientX, startLeft: el.scrollLeft, moved: 0};
    el.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollerRef.current;
    if (!el || !dragRef.current.down) return;
    const delta = event.clientX - dragRef.current.startX;
    dragRef.current.moved = Math.max(dragRef.current.moved, Math.abs(delta));
    el.scrollLeft = dragRef.current.startLeft - delta;
  };

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollerRef.current;
    if (el?.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
    dragRef.current.down = false;
  };

  if (agents.length === 0) return null;

  return (
    <div className={cn('group/strip relative flex min-w-0 items-center', className)}>
      <div
        ref={scrollerRef}
        onScroll={syncEdges}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={endDrag}
        className="aui-thin-scrollbar flex min-w-0 flex-1 cursor-grab select-none items-center gap-1 overflow-x-auto p-1 active:cursor-grabbing"
      >
        {agents.map((agent) => (
          <AgentStripItem
            key={agent.id}
            agent={agent}
            active={agent.id === activeId}
            showRunning={showRunning}
            isDragging={() => dragRef.current.down}
            shouldBlockClick={() => dragRef.current.moved > 4}
          />
        ))}
      </div>

      {/* 两端翻页箭头 — 仅 hover 头像带时浮现，且该方向还有内容 */}
      {canLeft && (
        <button
          type="button"
          aria-label="prev"
          onClick={() => scrollPage(-1)}
          className="absolute inset-y-0 left-0 flex w-4 items-center justify-center bg-gradient-to-r from-sidebar to-transparent text-muted-foreground opacity-0 transition-opacity group-hover/strip:opacity-100"
        >
          <ChevronLeft size={12} />
        </button>
      )}
      {canRight && (
        <button
          type="button"
          aria-label="next"
          onClick={() => scrollPage(1)}
          className="absolute inset-y-0 right-0 flex w-4 items-center justify-center bg-gradient-to-l from-sidebar to-transparent text-muted-foreground opacity-0 transition-opacity group-hover/strip:opacity-100"
        >
          <ChevronRight size={12} />
        </button>
      )}
    </div>
  );
}

interface AgentStripItemProps {
  agent: StripAgent;
  active: boolean;
  /** 是否显示运行角标（透传自 AgentIconStrip） */
  showRunning: boolean;
  /** 拖拽中不弹信息卡 */
  isDragging: () => boolean;
  /** 刚发生过拖拽时拦截跳转 */
  shouldBlockClick: () => boolean;
}

/** 单个头像 — 悬浮 1s 弹出信息卡（头像、名称、会话数、最近活动） */
function AgentStripItem({agent, active, showRunning, isDragging, shouldBlockClick}: AgentStripItemProps) {
  const {t} = useTranslation('agents');
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  // 悬浮即预取，避免卡片弹出时还在转圈
  const [hovered, setHovered] = useState(false);

  const {data, isLoading} = useQuery<AgentThreadItem[]>({
    queryKey: ['threads', 'agent', agent.id],
    queryFn: () => api(`/threads?agent_id=${encodeURIComponent(agent.id)}`),
    enabled: hovered,
    staleTime: 30_000,
  });

  const threadCount = data?.length ?? 0;
  // 列表接口已按 updatedAt 倒序返回，取第一条即最近一次活动
  const latest = data?.[0];

  return (
    <HoverCard
      open={open}
      onOpenChange={(next) => setOpen(next && !isDragging())}
      openDelay={HOVER_OPEN_DELAY}
      closeDelay={HOVER_CLOSE_DELAY}
    >
      <HoverCardTrigger asChild>
        <NavLink
          to={`/agents/${agent.id}`}
          onPointerEnter={() => setHovered(true)}
          draggable={false}
          onDragStart={(event) => event.preventDefault()}
          onClick={(event) => {
            // 拖拽位移超过阈值视为滑动，不触发跳转
            if (shouldBlockClick()) event.preventDefault();
          }}
          className="relative shrink-0 rounded-full"
        >
          {showRunning && <AgentRunningBadge agentId={agent.id} />}
          {/* 未绑定模型：右下角橙色角标（运行指示灯占右上角，两者可共存） */}
          {!hasUsableModel(agent) && <AgentModelBadge />}
          <AgentAvatar
            icon={agent.avatar_icon ?? undefined}
            color={agent.avatar_color ?? undefined}
            name={agent.name}
            className={cn(
              'size-5 transition-transform hover:scale-110',
              active && 'ring-2 ring-inset ring-primary',
            )}
          />
        </NavLink>
      </HoverCardTrigger>

      <HoverCardContent
        side="right"
        align="start"
        sideOffset={8}
        className="w-64 cursor-pointer rounded-xl border-0 p-0 shadow-lg ring-1"
        onClick={() => navigate(`/agents/${agent.id}`)}
      >
        <div className="p-3">
          <div className="flex items-start gap-2.5">
            <AgentAvatar
              icon={agent.avatar_icon ?? undefined}
              color={agent.avatar_color ?? undefined}
              name={agent.name}
              className="size-10 rounded-xl"
            />
            <div className="min-w-0 flex-1 pt-0.5">
              <p className="truncate text-sm font-semibold leading-5">{agent.name}</p>
              <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                <MessagesSquare className="size-3 shrink-0" />
                <span>
                  {isLoading ? t('hover.loading') : t('hover.threadCount', {n: threadCount})}
                </span>
              </p>
            </div>
          </div>

          <div className="my-2.5 h-px bg-border" />

          <p className="line-clamp-2 text-xs leading-5 text-muted-foreground">
            {isLoading ? (
              t('hover.loading')
            ) : latest ? (
              <>
                <span className="text-foreground/70">{formatRelative(new Date(latest.updatedAt))}</span>
                <span className="px-1">·</span>
                <span>{latest.title || t('hover.untitled')}</span>
              </>
            ) : (
              t('hover.noThread')
            )}
          </p>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}