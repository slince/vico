'use client';

import { FolderSync, MonitorIcon, RefreshCw } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';

import { FileExplorer, type FileExplorerRef } from '@/components/file-explorer/FileExplorer';
import { FolderPickerDialog } from '@/components/file-explorer/FolderPickerDialog';
import { WorkspaceRequired } from '@/components/file-explorer/WorkspaceRequired';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useThreadWorkspace } from '@/hooks/use-thread-workspace';
import { useThreadExecutionEnv } from '@/hooks/use-thread-execution-env';
import { useFileExplorerStore } from '@/stores/fileExplorerStore';

/**
 * 文件树视图 — 右侧 Sidebar 中的文件浏览子视图。
 *
 * 负责工作目录路径展示、切换目录（文件夹选择弹窗）、刷新，以及目录树渲染。
 * 点击文件通过 store 的 openFile 在顶层 tab 模型中创建文件 tab。
 * 视图的显示/隐藏由上层 ChatSidebar 控制（始终挂载以保留目录树展开态）。
 * 会话未绑定工作区时不渲染目录树，改为展示「先绑定工作区」的提示与入口。
 */
export function FileExplorerView({ threadId }: { threadId: string }) {
  const openFile = useFileExplorerStore((s) => s.openFile);
  const { workspace, isLoading, bind } = useThreadWorkspace(threadId);
  // 远端会话：文件读写落在别台机器上，工具条必须标出来，否则路径和内容对不上会像 bug
  const { envId, env } = useThreadExecutionEnv(threadId);

  // 目录树命令式句柄，供刷新 / 切换目录后触发重载
  const explorerRef = useRef<FileExplorerRef>(null);

  const [cwd, setCwd] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [chdirOpen, setChdirOpen] = useState(false);

  /** 刷新目录树 */
  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await explorerRef.current?.reload();
    } finally {
      setRefreshing(false);
    }
  }, []);

  /** 选中目录后切换工作目录（workspace 绑定），成功后重载目录树 */
  const handleSelectDir = useCallback(
    async (path: string) => {
      try {
        const resolved = await bind(path);
        setCwd(resolved);
        setChdirOpen(false);
        await explorerRef.current?.reload();
      } catch {
        // 保持弹窗打开，便于用户重新选择
      }
    },
    [bind],
  );

  /** 打开/关闭目录选择弹窗 */
  const toggleChdir = useCallback(() => {
    setChdirOpen((v) => !v);
  }, []);

  /** 点击文件树中的文件：打开 tab（store 内部会激活该文件 tab） */
  const handleOpenFile = useCallback(
    (path: string, name: string) => {
      openFile(threadId, path, name);
    },
    [threadId, openFile],
  );

  // 会话未绑定工作区：不拉目录树，直接给出绑定入口（加载中先留空，避免闪烁提示）
  if (!workspace) {
    if (isLoading) return null;
    return (
      <WorkspaceRequired
        threadId={threadId}
        hint="该会话还没有绑定工作区，绑定后才能浏览项目文件。"
      />
    );
  }

  return (
    <>
      {/* 工具条：工作目录路径 + 切换目录 / 刷新 */}
      <div className="flex shrink-0 items-center gap-0.5 border-b px-2 py-1">
        {envId && (
          <span
            title={`工具与文件读写在这台机器（${env?.workspaceRoot ?? '远端工作区'}）上；路径按相对工作区的位置换算，本机文件不会自动同步。`}
            className="bg-muted text-muted-foreground flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px]"
          >
            <MonitorIcon className="size-3" />
            {env?.name ?? envId}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate px-1 font-mono text-[10px] text-muted-foreground/70">
          {cwd}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            size="icon"
            variant="ghost"
            onClick={toggleChdir}
            title="切换目录"
            className="size-7"
          >
            <FolderSync className="size-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            onClick={() => void refresh()}
            title="刷新"
            disabled={refreshing}
            className="size-7"
          >
            <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} />
          </Button>
        </div>
      </div>

      {/* 目录树 — 由可复用 FileExplorer 自行查询目录内容 */}
      <FileExplorer
        ref={explorerRef}
        directory={threadId}
        onOpenFile={handleOpenFile}
        onCwdChange={setCwd}
      />

      {/* 目录选择弹窗 — 浏览服务器文件系统切换工作目录 */}
      <FolderPickerDialog
        threadId={threadId}
        open={chdirOpen}
        onOpenChange={setChdirOpen}
        initialPath={cwd}
        onSelect={handleSelectDir}
      />
    </>
  );
}
