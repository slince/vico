import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {Brain, Check, ChevronRight, Copy, Loader2} from 'lucide-react';

import {api} from '@/api/client';
import {Button} from '@/components/ui/button';
import {Textarea} from '@/components/ui/textarea';
import {cn} from '@/lib/utils';

interface AgentMemoryPanelProps {
  agentId: string;
  agentName: string;
  onBack: () => void;
}

/** 记忆快照 — 与 GET /agents/:id/memory 返回对齐 */
interface MemorySnapshot {
  content: string;
  template: string;
  exists: boolean;
}

/** 自动保存防抖间隔 */
const AUTOSAVE_MS = 800;

/**
 * 侧边栏内的记忆页 —— 与提示词页同一套形态：阅读（markdown）与编辑（等宽源码）切换。
 *
 * 记忆存的是「当前用户 × 当前 Agent」的语义记忆（运行时会被注入系统提示词），
 * 写入是全量覆盖，后写覆盖先写，不做版本校验。
 */
export function AgentMemoryPanel({agentId, agentName, onBack}: AgentMemoryPanelProps) {
  const {t} = useTranslation('agents');
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const timerRef = useRef<number | null>(null);

  const {data, isLoading, isError, error} = useQuery<MemorySnapshot>({
    queryKey: ['agent-memory', agentId],
    queryFn: () => api(`/agents/${agentId}/memory`),
    staleTime: 30_000,
  });

  const content = data?.content ?? '';
  const template = data?.template ?? '';

  // 服务端内容到达/变化时同步草稿；本地有未保存改动时不覆盖
  useEffect(() => {
    if (draft === content) return;
    if (!editing) setDraft(content);
  }, [content, editing, draft]);

  const save = useMutation({
    mutationFn: (value: string) =>
      api(`/agents/${agentId}/memory`, {method: 'PUT', body: JSON.stringify({content: value})}),
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['agent-memory', agentId]}),
  });

  const dirty = draft !== content;
  const {mutate} = save;

  // 停止输入后自动保存
  useEffect(() => {
    if (!dirty) return;
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => mutate(draft), AUTOSAVE_MS);
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [draft, dirty, mutate]);

  const flush = useCallback(() => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    if (dirty) mutate(draft);
  }, [dirty, draft, mutate]);

  const stats = useMemo(() => {
    const lines = draft ? draft.split('\n').length : 0;
    const chars = draft.length;
    return {lines, chars};
  }, [draft]);

  const saving = save.isPending;
  const statusLabel = saving
    ? t('panel.saving')
    : dirty
      ? t('panel.unsaved')
      : t('panel.saved');

  return (
    <div className="flex h-full flex-col">
      {/* 面包屑：返回 / Agent / 设置 / 记忆 */}
      <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
        <Button variant="ghost" size="icon" className="size-7" onClick={onBack}>
          <ChevronRight size={16} className="rotate-180" />
        </Button>
        <span className="truncate text-sm">
          <span className="text-muted-foreground">{agentName}</span>
          <span className="text-muted-foreground"> / </span>
          <span className="text-muted-foreground">{t('panel.settingsTitle')}</span>
          <span className="text-muted-foreground"> / </span>
          <span className="font-medium">{t('panel.memory')}</span>
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* 卡片工具栏：文件名 + 保存状态 + 阅读/编辑 + 复制 */}
          <div className="flex shrink-0 items-center gap-1.5 border-b px-3 py-1.5">
            <code className="shrink-0 font-mono text-[11px] text-muted-foreground">
              {t('panel.memoryFileName')}
            </code>
            <span className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
              {saving ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                !dirty && <Check className="size-3 text-emerald-600" />
              )}
              <span className="truncate">{statusLabel}</span>
            </span>

            <div className="ml-auto flex shrink-0 items-center gap-1">
              <div className="flex items-center rounded-md bg-black/5 p-0.5 dark:bg-white/10">
                {(['read', 'edit'] as const).map((mode) => {
                  const active = mode === 'edit' ? editing : !editing;
                  return (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        if (mode === 'read') flush();
                        setEditing(mode === 'edit');
                      }}
                      className={cn(
                        'rounded px-2 py-0.5 text-[11px] transition-colors',
                        active
                          ? 'bg-background font-medium shadow-sm'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {mode === 'read' ? t('panel.modeRead') : t('panel.modeEdit')}
                    </button>
                  );
                })}
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="size-6"
                title={t('panel.copyPrompt')}
                onClick={() => void navigator.clipboard?.writeText(draft)}
              >
                <Copy className="size-3.5" />
              </Button>
            </div>
          </div>

          {/* 主体 */}
          <div className="min-h-0 flex-1 overflow-auto">
            {isLoading ? (
              <div className="flex h-full items-center justify-center">
                <Loader2 className="size-4 animate-spin text-muted-foreground" />
              </div>
            ) : editing ? (
              <Textarea
                value={draft}
                autoFocus
                placeholder={t('panel.memoryEditPlaceholder')}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    flush();
                  }
                }}
                spellCheck={false}
                className="min-h-full resize-none rounded-none border-0 bg-muted/30 px-3 py-2 font-mono text-xs leading-6 shadow-none focus-visible:ring-0"
              />
            ) : draft.trim() ? (
              <div
                data-aui="markdown"
                onDoubleClick={() => setEditing(true)}
                className="cursor-text px-3 py-3 text-sm"
              >
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{draft}</ReactMarkdown>
              </div>
            ) : (
              <div className="flex h-full flex-col items-center px-4 py-6 text-center">
                <Brain className="size-5 text-muted-foreground/50" />
                <p className="mt-2 text-xs text-muted-foreground">{t('panel.memoryEmptyHint')}</p>
                {/* 空记忆时给一份可参考的默认模板，只读展示 */}
                {template && (
                  <pre className="mt-4 w-full whitespace-pre-wrap rounded-lg bg-muted/40 px-3 py-2 text-left font-mono text-[11px] leading-5 text-muted-foreground">
                    {template}
                  </pre>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-4"
                  onClick={() => setEditing(true)}
                >
                  {t('panel.modeEdit')}
                </Button>
              </div>
            )}
          </div>

          {/* 底部统计 */}
          <div className="flex shrink-0 items-center border-t px-3 py-1 text-[11px] text-muted-foreground">
            <span className="tabular-nums">
              {t('panel.lineCount', {lines: stats.lines, chars: stats.chars})}
            </span>
            <span className="ml-auto">
              {editing ? t('panel.saveHint') : t('panel.doubleClickToEdit')}
            </span>
          </div>
        </div>

        {isError && (
          <p className="px-1 pt-1.5 text-[11px] text-destructive">
            {(error as Error).message}
          </p>
        )}
        {save.isError && (
          <p className="px-1 pt-1.5 text-[11px] text-destructive">
            {(save.error as Error).message}
          </p>
        )}
      </div>
    </div>
  );
}