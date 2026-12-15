'use client';

import { CheckCircle2, Info, Loader2, TriangleAlert } from 'lucide-react';
import type { FC } from 'react';

import { cn } from '@/lib/utils';
import { useChat } from '@/providers/chat-provider';
import { useSystemNoticeStore, type SystemNotice } from '@/stores/system-notice-store';

/** 指标 key → 展示文案（未登记的 key 原样输出 `key: value`） */
const METRIC_LABELS: Record<string, string> = {
  removedTokens: '节省 {value} tokens',
  archivedTurns: '归档 {value} 轮',
};

/** token 数字可读化：1234 → 1.2k */
function formatNumber(value: number | string): string {
  if (typeof value !== 'number') return value;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return `${value}`;
}

/** 单条通知的视觉：运行中转圈、完成打勾、失败告警、缺省信息图标 */
const NoticeIcon: FC<{ notice: SystemNotice }> = ({ notice }) => {
  if (notice.phase === 'start') {
    return <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />;
  }
  if (notice.level === 'success' || notice.phase === 'done') {
    return <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600" />;
  }
  if (notice.level === 'warn' || notice.level === 'error' || notice.phase === 'error') {
    return <TriangleAlert className="size-3.5 shrink-0 text-amber-600" />;
  }
  return <Info className="size-3.5 shrink-0 text-muted-foreground" />;
};

/** 一条系统通知：居中的浅色提示条（不属于任何 turn 的「系统消息」） */
const SystemNoticeRow: FC<{ notice: SystemNotice }> = ({ notice }) => {
  const metrics = Object.entries(notice.metrics ?? {});

  return (
    <div
      data-slot="aui_system-notice"
      data-kind={notice.kind}
      data-phase={notice.phase ?? 'done'}
      className={cn(
        'mx-auto flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1',
        'text-[11px] text-muted-foreground',
        notice.phase === 'start'
          ? 'border-dashed border-border bg-muted/40'
          : 'border-border/60 bg-muted/30',
      )}
    >
      <NoticeIcon notice={notice} />
      <span className="truncate">{notice.title}</span>
      {notice.detail && <span className="truncate opacity-70">· {notice.detail}</span>}
      {metrics.map(([key, value]) => {
        const template = METRIC_LABELS[key];
        const text = template
          ? template.replace('{value}', formatNumber(value))
          : `${key}: ${formatNumber(value)}`;
        return (
          <span
            key={key}
            className="rounded-full bg-background/60 px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
          >
            {text}
          </span>
        );
      })}
    </div>
  );
};

/**
 * 系统通知区 — 渲染在当前会话最新 turn 之后、composer 之前。
 *
 * 通知来自服务端 `data-notice` 帧（transient，刷新即消失），与 turn 无关，
 * 因此单独放在消息列表之外，而不是塞进 assistant 消息的 content。
 */
export const SystemNotices: FC = () => {
  const threadId = useChat().threadId;
  const notices = useSystemNoticeStore((state) =>
    threadId ? state.byThread[threadId] : undefined,
  );

  if (!notices?.length) return null;

  return (
    <div data-slot="aui_system-notices" className="mb-3 flex flex-col items-stretch gap-1.5">
      {notices.map((notice) => (
        <SystemNoticeRow
          key={`${notice.id ?? notice.kind}:${notice.at}`}
          notice={notice}
        />
      ))}
    </div>
  );
};
