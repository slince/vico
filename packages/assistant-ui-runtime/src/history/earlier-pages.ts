/**
 * 历史翻页状态：按线程 ID 记录「还有没有更早的轮次」与游标。
 *
 * local runtime 的 `history.load()` 只负责首屏，assistant-ui 的
 * `hasEarlier` / `loadEarlier` 只在 external store 里实现，所以翻页状态由本模块自己维护，
 * UI 通过 `useEarlierPages()` 订阅。
 */
import {ExportedMessageRepository} from '@assistant-ui/react';
import type {ThreadMessageLike} from '@assistant-ui/react';
import type {VicoTransport} from '../types.js';

/** 翻页状态快照（保持引用稳定，供 useSyncExternalStore 比较） */
export interface EarlierPagesState {
  /** 首屏历史是否已加载完成（未完成时不显示「加载更早」入口） */
  ready: boolean;
  /** 是否还有更早的轮次 */
  hasMore: boolean;
  /** 下一页游标（本页最老 turn 的 id） */
  nextCursor?: string;
  /** 是否有一页正在加载 */
  loading: boolean;
  /** 上一次加载失败的提示（成功后清空） */
  error?: string;
}

const EMPTY_STATE: EarlierPagesState = {ready: false, hasMore: false, loading: false};

/** 每个线程的翻页状态 */
const states = new Map<string, EarlierPagesState>();
/** 每个线程的取数依赖（由 history adapter 在创建时登记） */
const loaders = new Map<string, {transport: VicoTransport; pageSize: number}>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** 读取某线程的翻页状态；未登记时返回稳定的空状态 */
export function getEarlierPages(threadId?: string): EarlierPagesState {
  if (!threadId) return EMPTY_STATE;
  return states.get(threadId) ?? EMPTY_STATE;
}

/** 合并写入翻页状态 */
export function setEarlierPages(threadId: string, patch: Partial<EarlierPagesState>): void {
  const next = {...getEarlierPages(threadId), ...patch};
  states.set(threadId, next);
  emit();
}

/** 订阅翻页状态变化 */
export function subscribeEarlierPages(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 登记某线程的取数依赖（同一线程重复登记时覆盖） */
export function registerEarlierPageLoader(
  threadId: string,
  loader: {transport: VicoTransport; pageSize: number},
): void {
  loaders.set(threadId, loader);
}

/** 读取某线程的取数依赖 */
export function getEarlierPageLoader(
  threadId: string,
): {transport: VicoTransport; pageSize: number} | undefined {
  return loaders.get(threadId);
}

/** 清理某线程的状态（会话被删除或重新首屏加载时用） */
export function resetEarlierPages(threadId: string): void {
  states.delete(threadId);
  loaders.delete(threadId);
  emit();
}

/**
 * 把「更早一页」的消息拼到当前仓库前面。
 *
 * 更早页内部按时间升序串成一条链（首条 parentId 为 null）；当前仓库的第一条原本是根
 * （parentId 为 null），把它挂到更早页最后一条上，从而保持单链结构，
 * 其余 parentId 与 headId 原样保留（编辑/重生成的分支信息不丢）。
 *
 * @param current - `thread.export()` 得到的当前仓库
 * @param earlier - 更早一页的消息（时间升序）
 * @returns 可直接交给 `thread.import()` 的新仓库
 */
export function mergeEarlierMessages(
  current: ExportedMessageRepository,
  earlier: readonly ThreadMessageLike[],
): ExportedMessageRepository {
  const earlierItems = earlier.map((message, index) => ({
    message,
    parentId: index === 0 ? null : (earlier[index - 1]?.id ?? null),
  }));
  const lastEarlierId = earlierItems.length
    ? (earlierItems[earlierItems.length - 1]?.message.id ?? null)
    : null;

  const merged = [
    ...earlierItems,
    ...current.messages.map((item, index) =>
      index === 0 && item.parentId === null && lastEarlierId
        ? {...item, parentId: lastEarlierId}
        : item,
    ),
  ];

  return ExportedMessageRepository.fromBranchableArray(merged, {
    headId: current.headId ?? undefined,
  });
}
