import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { api } from '@/api/client';
import { useThread } from '@/hooks/use-thread';

export interface ThreadWorkspaceState {
  /** 已绑定的工作区绝对路径；未绑定为 null */
  workspace: string | null;
  /** 会话详情是否仍在加载（此时 workspace 为空不代表未绑定） */
  isLoading: boolean;
  /** 绑定工作区（调用 chdir 落库，并刷新会话详情缓存） */
  bind: (path: string) => Promise<string>;
}

/**
 * 会话工作区绑定状态 — 文件树 / 终端共用。
 *
 * 数据源是 `GET /api/v1/threads/:id` 的 `metadata.workspace`：后端创建会话时不再兜底
 * 默认工作区，所以「没有 metadata.workspace」就是真正的「未绑定」，前端据此给出绑定提示。
 */
export function useThreadWorkspace(threadId?: string): ThreadWorkspaceState {
  const queryClient = useQueryClient();
  const { data, isLoading } = useThread(threadId);

  const workspace = data?.metadata?.workspace ?? null;

  const bind = useCallback(
    async (path: string) => {
      const res = await api<{ cwd?: string; error?: string }>(
        `/threads/${threadId}/fs/chdir`,
        { method: 'POST', body: JSON.stringify({ path }) },
      );
      // 绑定结果落在 thread.metadata，刷新会话详情让所有消费方（文件树 / 终端）同步
      await queryClient.invalidateQueries({ queryKey: ['thread', threadId] });
      return res.cwd ?? path;
    },
    [threadId, queryClient],
  );

  return { workspace, isLoading, bind };
}
