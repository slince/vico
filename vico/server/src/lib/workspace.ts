/**
 * 线程工作目录解析 — 供文件系统 API 与终端共享。
 *
 * 工作目录只认线程自身的绑定关系：
 * 1. thread.metadata.workspace（创建会话时显式选择，或由 Agent 默认工作区
 *    `~/vico/agents/{id}` 兜底后落库，或通过 chdir 绑定，持久化到 ThreadStore）
 * 2. 空（未绑定，调用方按空值降级 / 提示用户先绑定）
 *
 * 注意：运行期不回退 agent.workspace —— 兜底只发生在创建会话那一刻（见 LoopAgent.createThread），
 * 之后只认 metadata，否则前端文件树 / 终端会呈现出「已绑定」的假象。
 */
import { EXECUTION_ENV_METADATA_KEY } from '@vico/utils';

import { getThreadStore } from './utils.js';

/**
 * 获取线程当前的工作目录。
 *
 * 返回 thread.metadata.workspace；未绑定时返回空字符串。
 */
export async function getThreadWorkspace(threadId: string): Promise<string> {
  const store = getThreadStore();

  const thread = await store.getThread(threadId);
  const bound = thread?.metadata?.workspace as string | undefined;
  return bound || '';
}

/**
 * 获取线程绑定的执行环境 id。
 *
 * 与 `@vico/tool` 的 `executionEnvIdOf` 同一口径：只认非空字符串；空值表示「本机」。
 */
export async function getThreadExecutionEnvId(threadId: string): Promise<string | undefined> {
  const store = getThreadStore();

  const thread = await store.getThread(threadId);
  const value = thread?.metadata?.[EXECUTION_ENV_METADATA_KEY];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
