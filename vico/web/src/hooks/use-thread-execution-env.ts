import { useEffect, useState } from 'react';

import { listExecEnvironments, type ExecEnvironment } from '@/api/exec';
import { useThread } from '@/hooks/use-thread';

export interface ThreadExecutionEnvState {
  /** 会话记录的执行环境 id；本机执行时为 null */
  envId: string | null;
  /** 对应环境信息（名称、平台、workspaceRoot）；离线或未加载到时为 null */
  env: ExecEnvironment | null;
}

/**
 * 会话的执行环境 — 与 `thread.metadata.executionEnvId` 同源。
 *
 * 与执行环境选择器不同：这里读的是「这个会话已经用的是哪台机器」，不是界面上的选择，
 * 所以切会话、刷新后都仍指向同一台。环境信息按 envId 单独拉一次在线列表，
 * 拿不到（机器离线 / 已吊销）就退化为只显示 id，而不是假装它不存在。
 */
export function useThreadExecutionEnv(threadId?: string): ThreadExecutionEnvState {
  const { data } = useThread(threadId);
  const stored = data?.metadata?.['executionEnvId'];
  const envId = typeof stored === 'string' && stored.trim() ? stored.trim() : null;

  const [env, setEnv] = useState<ExecEnvironment | null>(null);

  useEffect(() => {
    if (!envId) {
      setEnv(null);
      return;
    }
    let cancelled = false;
    void listExecEnvironments()
      .then((list) => {
        if (!cancelled) setEnv(list.find((item) => item.envId === envId) ?? null);
      })
      .catch(() => {
        // 拉列表失败只是拿不到名称，界面退化为 id，不影响文件树本身
      });
    return () => {
      cancelled = true;
    };
  }, [envId]);

  return { envId, env };
}
