'use client';

import {ArrowLeft, RefreshCw} from 'lucide-react';
import {useCallback, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';

import {FileExplorer, type FileExplorerRef} from '@/components/file-explorer/FileExplorer';
import {FileContentViewer} from '@/components/file-explorer/FileContentViewer';
import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';

interface OpenedFile {
  path: string;
  name: string;
}

/**
 * Agent 对话页右侧面板的「文件」页签 — 浏览 Agent 个人主页。
 *
 * 与普通聊天页的文件树不同，这里的根目录固定为 Agent 个人主页
 * `~/vico/agents/{agent-id}`（后端 `/api/v1/agents/:id/home/fs/*`），
 * 不受会话 workspace 绑定影响，也不提供切换目录。
 */
export function AgentFilesTab({ agentId }: { agentId: string }) {
  const { t } = useTranslation('agents');
  const explorerRef = useRef<FileExplorerRef>(null);

  const [refreshing, setRefreshing] = useState(false);
  const [cwd, setCwd] = useState<string | null>(null);
  const [opened, setOpened] = useState<OpenedFile | null>(null);
  const [content, setContent] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const apiBase = `/api/v1/agents/${agentId}/home/fs`;

  /** 目录树 listdir 地址 — 稳定引用，避免触发 FileExplorer 重载循环 */
  const listDirUrl = useCallback(
    (relPath: string) =>
      `${apiBase}/listdir${relPath ? `?path=${encodeURIComponent(relPath)}` : ''}`,
    [apiBase],
  );

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await explorerRef.current?.reload();
    } finally {
      setRefreshing(false);
    }
  }, []);

  /** 读取文件内容并展示（替换目录树区域） */
  const loadFile = useCallback(
    async (path: string, name: string) => {
      setOpened({ path, name });
      setContent(undefined);
      setError(undefined);
      setLoading(true);
      try {
        const res = await fetch(`${apiBase}/read?path=${encodeURIComponent(path)}`, {
          credentials: 'include',
        });
        const data = await res.json();
        if (data.error) throw new Error(data.error);
        setContent(data.content ?? '');
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [apiBase],
  );

  /** 保存编辑内容回主页文件 */
  const saveFile = useCallback(
    async (next: string) => {
      if (!opened) return;
      const res = await fetch(`${apiBase}/write`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ path: opened.path, content: next }),
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      setContent(next);
    },
    [apiBase, opened],
  );

  // 文件内容态：顶部返回 + 内容查看/编辑
  if (opened) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1">
          <Button
            size="icon"
            variant="ghost"
            onClick={() => setOpened(null)}
            title={t('panel.filesBack')}
            className="size-7"
          >
            <ArrowLeft className="size-4" />
          </Button>
          <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground/70">
            {opened.path}
          </span>
        </div>
        <FileContentViewer
          filePath={opened.path}
          fileName={opened.name}
          content={content}
          isLoading={loading}
          error={error}
          onReload={() => void loadFile(opened.path, opened.name)}
          onSave={saveFile}
        />
      </div>
    );
  }

  return (
    <>
      {/* 工具条：主页路径 + 刷新（不支持切换目录，根固定为 Agent 主页） */}
      <div className="flex shrink-0 items-center gap-0.5 border-b px-2 py-1">
        <span className="min-w-0 flex-1 truncate px-1 font-mono text-[10px] text-muted-foreground/70">
          {cwd ?? `~/vico/agents/${agentId}`}
        </span>
        <Button
          size="icon"
          variant="ghost"
          onClick={() => void refresh()}
          title={t('panel.filesRefresh')}
          disabled={refreshing}
          className="size-7"
        >
          <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} />
        </Button>
      </div>

      <FileExplorer
        ref={explorerRef}
        directory={agentId}
        listDirUrl={listDirUrl}
        onOpenFile={loadFile}
        onCwdChange={setCwd}
      />
    </>
  );
}