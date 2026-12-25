// @vico/wire - 传输抽象：把「一条双向消息通道」与具体载体（WebSocket / 内存）解耦

/** 通道关闭信息。 */
export interface WireCloseInfo {
  code?: number;
  reason?: string;
}

/**
 * 传输层的最小契约。
 *
 * 只要求「能发字符串、能收到字符串、能感知关闭」，因此 WebSocket、内存 loopback、
 * 将来可能的 stdio 管道都能实现。RPC 语义全部在 {@link WireChannel} 里，不落到传输层。
 */
export interface WireTransport {
  /** 发送一帧（已编码字符串）。实现必须吞掉「连接已关闭」类错误，由通道统一处理关闭语义。 */
  send(data: string): void;
  /** 主动关闭通道。 */
  close(code?: number, reason?: string): void;
  /** 注册消息回调（单次注册，后注册覆盖前注册）。 */
  onMessage(cb: (data: string) => void): void;
  /** 注册关闭回调（单次注册）。 */
  onClose(cb: (info: WireCloseInfo) => void): void;
}
