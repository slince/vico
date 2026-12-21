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
  remainingTokens: '剩余 {value}',
  limitTokens: '上限 {value}',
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
  if (notice.level === 'warn' || notice.level === 'error' || notice.phase === 'error') {
    return <TriangleAlert className="size-3.5 shrink-0 text-amber-600" />;
  }
  if (notice.level === 'success') {
    return <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600" />;
  }
  // phase=done 但 level=info 表示「做完了但没有值得庆贺的结果」（如无需压缩），保持信息图标
  if (notice.phase === 'done' && notice.level !== 'info') {
    return <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600" />;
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
 * 压缩专用通知（kind = `context-compaction` 且带前后 token 对比）。
 *
 * 压缩是唯一有「前后对比」语义的通知：一行胶囊装不下「省了多少 / 还剩多少 / 占上限几成」，
 * 所以单独做成两行卡片。start 阶段只是不确定进度条（此时还不知道压缩后的量）。
 */
const CompactionNoticeRow: FC<{ notice: SystemNotice }> = ({ notice }) => {
  const removed = Number(notice.metrics?.removedTokens ?? 0);
  const remaining = Number(notice.metrics?.remainingTokens ?? 0);
  const limit = Number(notice.metrics?.limitTokens ?? 0);
  const archived = Number(notice.metrics?.archivedTurns ?? 0);
  const before = removed + remaining;
  const savedRatio = before > 0 ? Math.round((removed / before) * 100) : 0;
  const usedRatio = limit > 0 ? Math.min(100, Math.round((remaining / limit) * 100)) : 0;

  if (notice.phase === 'start') {
    return (
      <div
        data-slot="aui_system-notice"
        data-kind={notice.kind}
        data-phase="start"
        className="border-border bg-muted/40 mx-auto flex w-full max-w-md flex-col gap-1.5 rounded-lg border border-dashed px-3 py-2"
      >
        <div className="text-muted-foreground flex items-center gap-1.5 text-[11px]">
          <Loader2 className="size-3.5 shrink-0 animate-spin" />
          <span className="truncate">{notice.title}</span>
        </div>
        <div className="bg-border/60 h-1 w-full overflow-hidden rounded-full">
          <div className="bg-muted-foreground/40 h-full w-1/3 animate-pulse rounded-full" />
        </div>
      </div>
    );
  }

  if (notice.phase === 'error') {
    return (
      <div
        data-slot="aui_system-notice"
        data-kind={notice.kind}
        data-phase="error"
        className="border-border mx-auto flex w-full max-w-md items-center gap-1.5 rounded-lg border bg-amber-500/5 px-3 py-2 text-[11px] text-muted-foreground"
      >
        <TriangleAlert className="size-3.5 shrink-0 text-amber-600" />
        <span className="truncate">{notice.title}</span>
        {notice.detail && <span className="truncate opacity-70">· {notice.detail}</span>}
      </div>
    );
  }

  return (
    <div
      data-slot="aui_system-notice"
      data-kind={notice.kind}
      data-phase="done"
      className="border-border/60 bg-muted/30 mx-auto flex w-full max-w-md flex-col gap-1.5 rounded-lg border px-3 py-2"
    >
      <div className="text-muted-foreground flex items-center gap-1.5 text-[11px]">
        <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600" />
        <span className="truncate">{notice.title}</span>
        {archived > 0 && <span className="truncate opacity-70">· 归档 {archived} 轮</span>}
        {savedRatio > 0 && (
          <span className="ml-auto shrink-0 rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-600">
            省 {savedRatio}%
          </span>
        )}
      </div>
      {before > 0 && (
        <div className="flex items-baseline gap-1.5 tabular-nums">
          <span className="text-muted-foreground/60 text-xs line-through decoration-muted-foreground/40">
            {formatNumber(before)}
          </span>
          <span className="text-muted-foreground/40 text-[10px]">→</span>
          <span className="text-foreground text-sm font-medium">{formatNumber(remaining)}</span>
          <span className="text-muted-foreground/50 text-[10px]">tokens</span>
          {limit > 0 && (
            <span className="text-muted-foreground/50 ml-auto shrink-0 text-[10px]">
              上限 {formatNumber(limit)}
            </span>
          )}
        </div>
      )}
      {limit > 0 && (
        <div className="flex items-center gap-2">
          <div className="bg-border/60 h-1 flex-1 overflow-hidden rounded-full">
            <div
              className="h-full rounded-full bg-emerald-500/70"
              style={{ width: `${usedRatio}%` }}
            />
          </div>
          <span className="text-muted-foreground/50 shrink-0 font-mono text-[10px] tabular-nums">
            占上限 {usedRatio}%
          </span>
        </div>
      )}
    </div>
  );
};

/** 是否具备压缩专用卡片所需的前后对比数据（旧版 / 自动压缩的通知没有 remainingTokens） */
const hasCompactionMetrics = (notice: SystemNotice) =>
  notice.kind === 'context-compaction' && notice.metrics?.remainingTokens !== undefined;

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
      {notices.map((notice) =>
        hasCompactionMetrics(notice) ? (
          <CompactionNoticeRow key={`${notice.id ?? notice.kind}:${notice.at}`} notice={notice} />
        ) : (
          <SystemNoticeRow key={`${notice.id ?? notice.kind}:${notice.at}`} notice={notice} />
        ),
      )}
    </div>
  );
};
