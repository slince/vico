import type {Thread} from '@vico/thread';
import type {AgentMessage} from '@vico/model';

/** 列表返回的线程项 — 在 Thread 基础上附加可见消息计数 */
export interface ThreadItem extends Thread {
  /** 可见消息总数（不含 tool 角色） */
  messageCount: number;
}

/** 详情返回的线程（含消息列表，vico 的 AgentMessage 协议） */
export interface ThreadDetail extends ThreadItem {
  messages: AgentMessage[];
  /** turn 分页：是否还有更早的轮次 */
  hasMore?: boolean;
  /** turn 分页：下一页游标（本页最老 turn 的 id），无更多时为 undefined */
  nextCursor?: string;
}

/** Dashboard 最近的线程项（含最后一条消息预览） */
export interface RecentThread {
  id: string;
  title: string;
  agentName?: string;
  messageCount: number;
  lastMessage?: string;
  updatedAt: number;
}
