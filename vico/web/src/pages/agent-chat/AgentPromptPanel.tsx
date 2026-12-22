import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {Check, ChevronRight, Copy, Loader2, Maximize2} from 'lucide-react';

import {api} from '@/api/client';
import {Button} from '@/components/ui/button';
import {Textarea} from '@/components/ui/textarea';
import {cn} from '@/lib/utils';

interface AgentPromptPanelProps {
  agentId: string;
  agentName: string;
  prompt: string;
  onBack: () => void;
  /** 只读：非归属人/非 admin，强制阅读态并隐藏编辑入口 */
  readOnly?: boolean;
}

/** 自动保存防抖间隔 */
const AUTOSAVE_MS = 800;

/**
 * 侧边栏内的提示词页 —— 预览（阅读）与编辑两种形态在同一张卡片里切换。
 *
 * 交互对齐文件编辑器习惯：阅读态双击进入编辑、Cmd/Ctrl+S 立即保存、停止输入自动保存，
 * 顶部显示保存状态，底部显示行数与词数。
 */
export function AgentPromptPanel({
  agentId,
  agentName,
  prompt,
  onBack,
  readOnly,
}: AgentPromptPanelProps) {
  const {t} = useTranslation('agents');
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const isEditing = !readOnly && editing;
  const [draft, setDraft] = useState(prompt);
  const timerRef = useRef<number | null>(null);

  // 服务端内容变化时同步；正在编辑或本地有未保存改动时不覆盖草稿
  useEffect(() => {
    if (!isEditing && draft === prompt) setDraft(prompt);
  }, [prompt, editing, draft]);

  const save = useMutation({
    mutationFn: (value: string) =>
      api(`/agents/${agentId}`, {method: 'PATCH', body: JSON.stringify({system_prompt: value})}),
    onSuccess: () => {
      queryClient.invalidateQueries({queryKey: ['agent', agentId]});
    },
  });

  const dirty = draft !== prompt;

  const {mutate} = save;
  // 停止输入后自动保存；卸载时清掉计时器，避免对已切走的 Agent 发请求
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
    const words = draft.trim() ? draft.trim().split(/\s+/).length : 0;
    return {lines, words};
  }, [draft]);

  const saving = save.isPending;
  const statusLabel = saving
      ? t('panel.saving')
      : dirty
        ? t('panel.unsaved')
        : t('panel.saved');

  return (
    <div className="flex h-full flex-col">
      {/* 面包屑：返回 / Agent / 设置 / 提示词 */}
      <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
        <Button variant="ghost" size="icon" className="size-7" onClick={onBack}>
          <ChevronRight size={16} className="rotate-180" />
        </Button>
        <span className="truncate text-sm">
          <span className="text-muted-foreground">{agentName}</span>
          <span className="text-muted-foreground"> / </span>
          <span className="text-muted-foreground">{t('panel.settingsTitle')}</span>
          <span className="text-muted-foreground"> / </span>
          <span className="font-medium">{t('panel.prompt')}</span>
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* 卡片工具栏：文件名 + 保存状态 + 阅读/编辑 + 复制 */}
          <div className="flex shrink-0 items-center gap-1.5 border-b px-3 py-1.5">
            <code className="shrink-0 font-mono text-[11px] text-muted-foreground">
              {t('panel.promptFileName')}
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
              {/* 阅读 / 编辑 分段切换；只读下隐藏 */}
              {!readOnly && (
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
              )}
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

          {/* 主体：阅读 = markdown 渲染，编辑 = 等宽文本域 */}
          <div className="min-h-0 flex-1 overflow-auto">
            {isEditing ? (
              <Textarea
                value={draft}
                autoFocus
                placeholder={t('systemPromptPlaceholder')}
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
                onDoubleClick={readOnly ? undefined : () => setEditing(true)}
                className="cursor-text px-3 py-3 text-sm"
              >
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{draft}</ReactMarkdown>
              </div>
            ) : (
              <div className="flex h-full flex-col items-center justify-center px-4 text-center">
                <Maximize2 className="size-5 text-muted-foreground/50" />
                <p className="mt-2 text-xs text-muted-foreground">{t('panel.promptEmptyHint')}</p>
              </div>
            )}
          </div>

          {/* 底部统计 */}
          <div className="flex shrink-0 items-center border-t px-3 py-1 text-[11px] text-muted-foreground">
            <span className="tabular-nums">
              {t('panel.lineWordCount', {lines: stats.lines, words: stats.words})}
            </span>
            <span className="ml-auto">
              {isEditing ? t('panel.saveHint') : readOnly ? '' : t('panel.doubleClickToEdit')}
            </span>
          </div>
        </div>

        {save.isError && (
          <p className="px-1 pt-1.5 text-[11px] text-destructive">
            {(save.error as Error).message}
          </p>
        )}
      </div>
    </div>
  );
}