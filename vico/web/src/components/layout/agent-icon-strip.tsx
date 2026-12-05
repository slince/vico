import {useCallback, useEffect, useRef, useState} from 'react';
import {NavLink} from 'react-router-dom';
import {ChevronLeft, ChevronRight} from 'lucide-react';

import {AgentAvatar} from '@/components/agent-avatar';
import {cn} from '@/lib/utils';

export interface StripAgent {
  id: string;
  name: string;
  avatar_icon?: string | null;
  avatar_color?: string | null;
}

interface AgentIconStripProps {
  agents: StripAgent[];
  /** 当前所在 Agent，用于高亮 */
  activeId?: string;
  className?: string;
}

/**
 * 「Agent」菜单折叠态下的横向头像带。
 *
 * 一行铺开全部 Agent 头像，超出部分可左右切换：按住拖拽、滚轮横向滚动、hover 两端箭头翻页。
 * 拖拽后不会误触发跳转（位移超过阈值时拦截 click）。
 */
export function AgentIconStrip({agents, activeId, className}: AgentIconStripProps) {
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
        className="aui-thin-scrollbar flex min-w-0 flex-1 cursor-grab select-none items-center gap-1 overflow-x-auto active:cursor-grabbing"
      >
        {agents.map((agent) => (
          <NavLink
            key={agent.id}
            to={`/agents/${agent.id}`}
            title={agent.name}
            draggable={false}
            onDragStart={(event) => event.preventDefault()}
            onClick={(event) => {
              // 拖拽位移超过阈值视为滑动，不触发跳转
              if (dragRef.current.moved > 4) event.preventDefault();
            }}
            className="shrink-0 rounded-full ring-offset-1 ring-offset-sidebar"
          >
            <AgentAvatar
              icon={agent.avatar_icon ?? undefined}
              color={agent.avatar_color ?? undefined}
              name={agent.name}
              className={cn(
                'size-5 transition-transform hover:scale-110',
                agent.id === activeId && 'ring-2 ring-primary',
              )}
            />
          </NavLink>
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