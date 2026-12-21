/**
 * 系统通知 Store（transient）。
 *
 * 服务端在 turn 执行过程中的通知（如上下文压缩）通过 `data-notice` 帧下发，
 * 由 runtime 的 `onData` 回调写入这里，再由 `SystemNotices` 渲染成独立于 turn 的提示条。
 *
 * 这里的状态是纯瞬时 UI 状态：不落库、不参与历史加载，刷新即消失（与 `transient` 语义一致）。
 * 同一件事的「开始 → 完成」用 `id` 关联，合并成一条提示，避免出现两条重复文案。
 */
import { create } from 'zustand';
import type { NoticePayload } from '@vico/assistant-ui-runtime';

/** 一条待渲染的系统通知（payload + 写入时间，供列表稳定排序与去重 key 使用） */
export interface SystemNotice extends NoticePayload {
  /** 首次写入时间（毫秒） */
  at: number;
}

/** 每个会话最多保留的通知条数（旧的先丢弃，避免长期占用界面） */
const MAX_NOTICES_PER_THREAD = 5;

interface SystemNoticeState {
  /** threadId → 该会话当前的通知列表 */
  byThread: Record<string, SystemNotice[]>;
  /**
   * threadId → 是否有「手动压缩」在途中。
   *
   * 与 turn 内的自动压缩不同，手动压缩是一次独立的 HTTP 请求，期间会话锁被占用，
   * 用户此时发送消息只会排队等待。因此用这个标记锁住 composer，让「不能发」这件事可见。
   */
  manualCompacting: Record<string, boolean>;
  /** 新一轮 run 开始：清空该会话上一轮遗留的通知 */
  begin: (threadId: string) => void;
  /** 写入/合并一条通知 */
  apply: (threadId: string, payload: NoticePayload) => void;
  /** 清空该会话的通知（会话切换、主动关闭时使用） */
  clear: (threadId: string) => void;
  /** 标记/解除该会话的手动压缩中状态 */
  setManualCompacting: (threadId: string, compacting: boolean) => void;
}

export const useSystemNoticeStore = create<SystemNoticeState>((set) => ({
  byThread: {},
  manualCompacting: {},

  begin: (threadId) =>
    set((state) => {
      if (!state.byThread[threadId]?.length) return state;
      return { byThread: { ...state.byThread, [threadId]: [] } };
    }),

  apply: (threadId, payload) =>
    set((state) => {
      const list = state.byThread[threadId] ?? [];
      const next = [...list];
      // 同一 id 的事件（start → done / error）原地更新，保留首次出现的位置与时间
      const index = payload.id ? next.findIndex((item) => item.id === payload.id) : -1;
      if (index >= 0) {
        next[index] = { ...payload, at: next[index]!.at };
      } else {
        next.push({ ...payload, at: Date.now() });
      }
      return {
        byThread: { ...state.byThread, [threadId]: next.slice(-MAX_NOTICES_PER_THREAD) },
      };
    }),

  clear: (threadId) =>
    set((state) => {
      if (!state.byThread[threadId]) return state;
      const { [threadId]: _removed, ...rest } = state.byThread;
      return { byThread: rest };
    }),

  setManualCompacting: (threadId, compacting) =>
    set((state) => {
      const current = state.manualCompacting[threadId] === true;
      if (current === compacting) return state;
      const next = { ...state.manualCompacting };
      if (compacting) next[threadId] = true;
      else delete next[threadId];
      return { manualCompacting: next };
    }),
}));
