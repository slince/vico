// @vico/wire - 传输抽象：把「一条双向消息通道」与具体载体（WebSocket / 内存）解耦

/** 通道关闭信息。 */
export interface WireCloseInfo {
  code?: number;
  reason?: string;
}

/**
 * 传输层的最小契约。
 *
 * 只要求「能发字符串与字节、能收到两者、能感知关闭」，因此 WebSocket、内存 loopback、
 * 将来可能的 stdio 管道都能实现。RPC 语义全部在 {@link WireChannel} 里，不落到传输层。
 *
 * 文本与二进制是**两条独立车道**：文本帧是协议（JSON），二进制帧只能是大块载荷。
 * 这个区分由载体天然提供（WebSocket 的文本/二进制帧、内存实现按类型透传），
 * 上层因此不需要给载荷做 base64。
 */
export interface WireTransport {
  /**
   * 发送一帧：字符串走文本车道，`Uint8Array` 走二进制车道。
   *
   * 实现必须吞掉「连接已关闭」类错误，由通道统一处理关闭语义。
   */
  send(data: string | Uint8Array): void;
  /** 主动关闭通道。 */
  close(code?: number, reason?: string): void;
  /** 注册消息回调（单次注册，后注册覆盖前注册）。 */
  onMessage(cb: (data: string | Uint8Array) => void): void;
  /** 注册关闭回调（单次注册）。 */
  onClose(cb: (info: WireCloseInfo) => void): void;
}
