// @vico/wire - WebSocket 传输适配器

import type WebSocket from 'ws';

import type { WireTransport } from './transport.js';

/** WebSocket 关闭码：正常关闭。 */
const CLOSE_NORMAL = 1000;

/**
 * 把一条已建立的 `ws` 连接包装成 {@link WireTransport}。
 *
 * 只做「收发字符串 + 关闭通知」的搬运；连接建立与握手由 `client` / `server` 负责。
 *
 * @param socket - 已打开（或在打开中）的 ws 连接
 * @returns 传输实现
 */
export function webSocketTransport(socket: WebSocket): WireTransport {
  let messageHandler: ((data: string) => void) | undefined;
  let closeHandler: ((info: { code?: number; reason?: string }) => void) | undefined;

  socket.on('message', (raw) => {
    messageHandler?.(typeof raw === 'string' ? raw : raw.toString());
  });

  socket.on('close', (code, reason) => {
    closeHandler?.({ code, reason: reason.toString() || undefined });
  });

  // 错误事件必须消费：Node 里未监听的 'error' 会直接抛出并终止进程
  socket.on('error', (error) => {
    closeHandler?.({ reason: error.message });
  });

  return {
    send(data) {
      if (socket.readyState !== socket.OPEN) return;
      socket.send(data);
    },
    close(code, reason) {
      // CONNECTING 状态下直接 terminate（ws 会抛 "WebSocket was closed before the connection was established"）
      if (socket.readyState === socket.CONNECTING) {
        socket.terminate();
        return;
      }
      socket.close(code ?? CLOSE_NORMAL, reason);
    },
    onMessage(callback) {
      messageHandler = callback;
    },
    onClose(callback) {
      closeHandler = callback;
    },
  };
}
