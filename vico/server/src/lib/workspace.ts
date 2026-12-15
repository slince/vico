/**
 * 线程工作目录解析 — 供文件系统 API 与终端共享。
 *
 * 工作目录只认线程自身的绑定关系：
 * 1. thread.metadata.workspace（创建会话时显式选择，或通过 chdir 绑定，持久化到 ThreadStore）
 * 2. 空（未绑定，调用方按空值降级 / 提示用户先绑定）
 *
 * 注意：不再回退 agent.workspace —— 创建会话时不做兜底，未选择工作区的会话就是「未绑定」，
 * 否则前端文件树 / 终端会呈现出「已绑定」的假象。
 */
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
