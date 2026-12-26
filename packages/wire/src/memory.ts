// @vico/wire - 内存传输对：测试与同进程模拟用，不经网络

import type { WireCloseInfo, WireTransport } from './transport.js';

/** 内存传输对。 */
export interface MemoryPair {
  /** 一端的传输 */
  a: WireTransport;
  /** 另一端的传输 */
  b: WireTransport;
  /** 主动断开两端 */
  close(): void;
}

/**
 * 内存传输的一端。
 *
 * 消息用 `queueMicrotask` 投递，模拟「异步到达」，从而覆盖真实网络下的时序问题
 * （响应早于 pending 登记、关闭早于调用返回等）。同进程跑 daemon 与 hub 的集成
 * 测试也用它，避免真起 WebSocket 端口。
 */
class MemoryEnd implements WireTransport {
  peer?: MemoryEnd;

  private messageHandler?: (data: string | Uint8Array) => void;

  private closeHandler?: (info: WireCloseInfo) => void;

  private closed = false;

  send(data: string | Uint8Array): void {
    if (this.closed) return;
    const target = this.peer;
    queueMicrotask(() => {
      if (target?.closed) return;
      target?.deliver(data);
    });
  }

  close(code?: number, reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    const info: WireCloseInfo = { code, reason };
    queueMicrotask(() => {
      this.notifyClose(info);
      this.peer?.notifyClose(info);
    });
  }

  onMessage(callback: (data: string | Uint8Array) => void): void {
    this.messageHandler = callback;
  }

  onClose(callback: (info: WireCloseInfo) => void): void {
    this.closeHandler = callback;
  }

  private deliver(data: string | Uint8Array): void {
    this.messageHandler?.(data);
  }

  private notifyClose(info: WireCloseInfo): void {
    this.closeHandler?.(info);
  }
}

/**
 * 创建一对互相连通的内存传输。
 *
 * @returns 互连的两个传输，任一端的 `close` 会同时关闭两端
 */
export function createMemoryPair(): MemoryPair {
  const a = new MemoryEnd();
  const b = new MemoryEnd();
  a.peer = b;
  b.peer = a;

  return { a, b, close: () => a.close() };
}
