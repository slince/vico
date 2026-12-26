// @vico/wire - 连接发起端：WebSocket 建连 + 握手（hello / hello-ok）

import WebSocket from 'ws';

import { WireChannel, WireRpcError } from './channel.js';
import { MIN_PROTOCOL_VERSION, PROTOCOL_VERSION } from './protocol.js';
import type { EnvInfo, Frame, WireRole } from './protocol.js';
import type { WireHandler } from './channel.js';
import { webSocketTransport } from './ws-transport.js';

/** 建连参数。 */
export interface ConnectWireOptions {
  /** hub 的 WebSocket 地址，如 `wss://master/api/v1/exec/channel` */
  url: string;
  /** 角色：daemon 长期驻留并可被反向调用；client 为临时连接 */
  role: WireRole;
  /** device token，放在 `Authorization: Bearer` 头里 */
  token?: string;
  /** 环境描述；`role: 'daemon'` 时必填 */
  env?: EnvInfo;
  /** 额外请求头 */
  headers?: Record<string, string>;
  /** 建连 + 握手超时，缺省 10s */
  handshakeTimeoutMs?: number;
  /** 单次调用默认超时 */
  defaultTimeoutMs?: number;
  /** 单通道最大在途请求数 */
  maxInflight?: number;
  /** 预注册的处理器（被反向调用时使用） */
  handlers?: Record<string, WireHandler>;
}

/**
 * 发起一条 wire 连接并完成握手。
 *
 * 流程：TCP/TLS 连接 → 发 `hello`（含版本、角色、token）→ 等 `hello-ok`。
 * 版本不兼容或鉴权失败时以 {@link WireRpcError} 抛出并关闭连接，不留下半开状态。
 *
 * @param options - 建连参数
 * @returns 已握手的通道
 */
export async function connectWire(options: ConnectWireOptions): Promise<WireChannel> {
  const handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000;

  const socket = new WebSocket(options.url, {
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...options.headers,
    },
  });

  await waitOpen(socket, handshakeTimeoutMs);

  const channel = new WireChannel({
    transport: webSocketTransport(socket),
    ...(options.defaultTimeoutMs !== undefined ? { defaultTimeoutMs: options.defaultTimeoutMs } : {}),
    ...(options.maxInflight !== undefined ? { maxInflight: options.maxInflight } : {}),
    ...(options.handlers ? { handlers: options.handlers } : {}),
  });

  const ready = channel.nextControl(isHandshakeReply, handshakeTimeoutMs);
  // nextControl 的拒绝路径不能变成未处理的 rejection：通道关闭时握手也会失败
  ready.catch(() => undefined);

  channel.sendControl({
    t: 'hello',
    role: options.role,
    version: PROTOCOL_VERSION,
    minVersion: MIN_PROTOCOL_VERSION,
    ...(options.token ? { token: options.token } : {}),
    ...(options.env ? { env: options.env } : {}),
  });

  const reply = await ready;

  if (reply.t === 'hello-error') {
    channel.close(1008, reply.error.message);
    throw new WireRpcError(reply.error);
  }

  return channel;
}

/** 判定是否为握手响应帧。 */
function isHandshakeReply(frame: Frame): boolean {
  return frame.t === 'hello-ok' || frame.t === 'hello-error';
}

/**
 * 等待 WebSocket 打开。
 *
 * 必须在握手前完成：`ws` 在 CONNECTING 状态下 `send` 会抛错。
 *
 * @param socket - 连接
 * @param timeoutMs - 超时
 */
async function waitOpen(socket: WebSocket, timeoutMs: number): Promise<void> {
  if (socket.readyState === socket.OPEN) return;

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      socket.terminate();
      reject(new WireRpcError({ code: 'ENV_OFFLINE', message: `connect ${socket.url} timed out` }));
    }, timeoutMs);
    timer.unref?.();

    const onOpen = () => {
      cleanup();
      resolve();
    };
    const onError = (error: Error) => {
      cleanup();
      reject(new WireRpcError({ code: 'ENV_OFFLINE', message: error.message }));
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('open', onOpen);
      socket.off('error', onError);
    };

    socket.once('open', onOpen);
    socket.once('error', onError);
  });
}
