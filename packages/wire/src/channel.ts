// @vico/wire - 对称 RPC 通道：双端都可发 req 的请求/响应关联与超时控制

import { decodeFrame, encodeFrame, toBase64 } from './codec.js';
import type { Frame, StreamChunk, StreamKind, WireError, WireErrorCode } from './protocol.js';
import type { WireCloseInfo, WireTransport } from './transport.js';

/** 默认单次调用超时（毫秒）。 */
const DEFAULT_TIMEOUT_MS = 30_000;

/** 默认单通道最大在途请求数。 */
const DEFAULT_MAX_INFLIGHT = 8;

/**
 * 流式调用的默认窗口（字节）。
 *
 * 被调方推流时，未确认字节达到窗口就停下等 `stream-ack`。1 MiB 够吃下一次
 * `ls -R` 之类的突发输出，又不会让一条 web ws 缓冲里堆几十 MB。
 */
const DEFAULT_STREAM_WINDOW_BYTES = 1_048_576;

/** 带错误码的通道异常，便于上层按 code 分流（如 TIMEOUT / OUTSIDE_WORKSPACE）。 */
export class WireRpcError extends Error {
  /** 错误码 */
  readonly code: WireErrorCode;

  constructor(error: WireError) {
    super(error.message);
    this.name = 'WireRpcError';
    this.code = error.code;
  }
}

/**
 * 方法处理器收到的调用上下文。
 *
 * 非流式请求里 `emit` 一律抛错；`aborted` 表示调用方已用 `stream-close` 要求收尾。
 */
export interface WireCallContext {
  /** 本次调用 id */
  id: string;
  /** 调用方是否声明了 `stream: true` */
  stream: boolean;
  /** 调用方是否已要求停止推流 */
  readonly aborted: boolean;
  /**
   * 推一块数据（仅流式请求可用）。
   *
   * 窗口满时会挂起，直到调用方 ack；生产侧应 `await` 它，让背压自然传导
   * （例如暂停读子进程 stdout）。
   *
   * @param chunk - 文本或二进制；二进制自动 base64 编码
   * @param options.stream - 归到 stdout 还是 stderr，缺省 stdout
   */
  emit: (chunk: string | Uint8Array, options?: { stream?: StreamKind }) => Promise<void>;
}

/** 方法处理器：参数与返回值都是已解码的 JSON 结构。 */
export type WireHandler = (
  params: unknown,
  context: WireCallContext,
) => unknown | Promise<unknown>;

/** 流式调用的接收选项。 */
export interface CallStreamOptions {
  /** 每收到一块就回调；返回 Promise 时会被 await，用于把消费速度反馈成 ack 节奏 */
  onChunk: (chunk: StreamChunk) => void | Promise<void>;
  /**
   * 无进展超时：每收到一块就重置。
   *
   * 流式调用没有总时长上限（长命令本来就要跑很久），只保证「一直有进展」。
   * 需要硬上限时由方法自身（如 `bash.exec` 的 `timeoutMs`）负责。
   */
  idleTimeoutMs?: number;
  /** 拿到本次请求 id 后回调，供取消类接口引用 */
  onRequestId?: (id: string) => void;
}

/** 通道构造参数。 */
export interface WireChannelOptions {
  transport: WireTransport;
  /** 单次调用默认超时，缺省 30s */
  defaultTimeoutMs?: number;
  /** 单通道最大在途请求数，缺省 8；超出排队而非直接失败 */
  maxInflight?: number;
  /** 流式调用窗口（字节），缺省 1 MiB；窗口越小背压越紧 */
  streamWindowBytes?: number;
  /** 预注册的方法处理器 */
  handlers?: Record<string, WireHandler>;
}

/** 在途请求记录。 */
interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: WireRpcError) => void;
  timer: NodeJS.Timeout;
}

/** 入站流（自己是被调方以外的调用方侧）消费状态。 */
interface InStream {
  onChunk: (chunk: StreamChunk) => void | Promise<void>;
  /** 已消费字节（累计），直接回给对面做流控 */
  bytes: number;
  /** 已要求对面收尾 */
  closed: boolean;
}

/** 出站流（自己是被调方）的发送状态。 */
interface OutStream {
  /** 已发送字节（累计） */
  sent: number;
  /** 对面已确认字节（累计） */
  acked: number;
  nextSeq: number;
  /** 调用方已要求停止 */
  closed: boolean;
  /** 等窗口的挂起者 */
  waiters: (() => void)[];
}

/**
 * 对称 RPC 通道。
 *
 * 与常见的「客户端发请求 / 服务端响应」不同，这里**两端都能发 `req`**：daemon 出站
 * 连上 hub 之后，hub 需要在这条连接上反向发指令。因此两个方向共用同一套
 * `id → pending` 关联表，收发逻辑完全对称。
 *
 * 关闭语义：通道一旦关闭，所有在途调用立即以 `ENV_OFFLINE` 拒绝，不做重试、
 * 不猜测对端状态——命令可能已经在远端跑了一半，重放只会更糟。
 */
export class WireChannel {
  private readonly transport: WireTransport;

  private readonly defaultTimeoutMs: number;

  private readonly maxInflight: number;

  private readonly streamWindowBytes: number;

  /** 入站流：`id → 消费状态`（我是调用方） */
  private readonly inStreams = new Map<string, InStream>();

  /** 出站流：`id → 发送状态`（我是被调方） */
  private readonly outStreams = new Map<string, OutStream>();

  private readonly handlers = new Map<string, WireHandler>();

  private readonly pending = new Map<string, Pending>();

  private readonly closeListeners: ((info: WireCloseInfo) => void)[] = [];

  private inflightOut = 0;

  private waiters: (() => void)[] = [];

  private controlWaiter?: {
    predicate: (frame: Frame) => boolean;
    resolve: (frame: Frame) => void;
    reject: (error: WireRpcError) => void;
    timer: NodeJS.Timeout;
  };

  private closedFlag = false;

  private seq = 0;

  constructor(options: WireChannelOptions) {
    this.transport = options.transport;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxInflight = Math.max(1, options.maxInflight ?? DEFAULT_MAX_INFLIGHT);
    this.streamWindowBytes = Math.max(1, options.streamWindowBytes ?? DEFAULT_STREAM_WINDOW_BYTES);
    for (const [method, handler] of Object.entries(options.handlers ?? {})) {
      this.handlers.set(method, handler);
    }

    this.transport.onMessage((data) => this.onMessage(data));
    this.transport.onClose((info) => this.handleClose(info));
  }

  /** 通道是否已关闭。 */
  get closed(): boolean {
    return this.closedFlag;
  }

  /** 注册方法处理器（同方法重复注册以最后一次为准）。 */
  register(method: string, handler: WireHandler): void {
    this.handlers.set(method, handler);
  }

  /** 注册关闭回调。 */
  onClose(listener: (info: WireCloseInfo) => void): void {
    this.closeListeners.push(listener);
  }

  /**
   * 发起一次调用。
   *
   * @param method - 方法名，取值见 `WIRE_METHODS`
   * @param params - 方法参数（可 JSON 序列化）
   * @param options.timeoutMs - 本次调用超时，缺省用通道默认值
   * @param options.onRequestId - 拿到本次请求 id 后回调，供取消类接口（如 `bash.cancel`）引用
   * @returns 对端返回的结果
   */
  async call<T = unknown>(
    method: string,
    params?: unknown,
    options?: { timeoutMs?: number; onRequestId?: (id: string) => void },
  ): Promise<T> {
    if (this.closedFlag) {
      throw new WireRpcError({ code: 'ENV_OFFLINE', message: 'channel closed' });
    }
    await this.acquireSlot();

    const id = `c${++this.seq}`;
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;
    // 回调在发帧前触发：调用方可能立刻就发 cancel（例如命令刚起就被中断）
    options?.onRequestId?.(id);

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.releaseSlot();
        reject(new WireRpcError({ code: 'RPC_TIMEOUT', message: `call ${method} timed out after ${timeoutMs}ms` }));
      }, timeoutMs);
      // 超时定时器不应拖住进程退出（测试、CLI 场景）
      timer.unref?.();

      this.pending.set(id, {
        resolve: (value) => {
          this.releaseSlot();
          resolve(value as T);
        },
        reject: (error) => {
          this.releaseSlot();
          reject(error);
        },
        timer,
      });

      this.send({ t: 'req', id, method, params });
    });
  }

  /**
   * 发起一次流式调用。
   *
   * `req` 带 `stream: true`，被调方可以在最终 `res` 之前推任意多块；每块都会
   * 交给 `onChunk`，返回后自动回 `stream-ack`。窗口（{@link WireChannelOptions.streamWindowBytes}）
   * 满时被调方挂起，所以消费慢会自然把生产方压住，而不是把内存堆满。
   *
   * 超时语义是「无进展」：每收到一块就重置计时。长命令没有总上限，硬上限由方法
   * 自己（如 `bash.exec` 的 `timeoutMs`）负责。
   *
   * @param method - 方法名
   * @param params - 方法参数
   * @param options - 消费回调与超时
   * @returns 最终结果（与普通 `call` 一致）
   */
  async callStream<T = unknown>(
    method: string,
    params: unknown,
    options: CallStreamOptions,
  ): Promise<T> {
    if (this.closedFlag) {
      throw new WireRpcError({ code: 'ENV_OFFLINE', message: 'channel closed' });
    }
    await this.acquireSlot();

    const id = `s${++this.seq}`;
    const idleTimeoutMs = options.idleTimeoutMs ?? this.defaultTimeoutMs;
    // 回调在发帧前触发：调用方可能立刻就发 cancel
    options.onRequestId?.(id);

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.inStreams.delete(id);
        this.releaseSlot();
        reject(
          new WireRpcError({
            code: 'RPC_TIMEOUT',
            message: `stream ${method} made no progress for ${idleTimeoutMs}ms`,
          }),
        );
      }, idleTimeoutMs);
      timer.unref?.();

      this.inStreams.set(id, { onChunk: options.onChunk, bytes: 0, closed: false });

      this.pending.set(id, {
        resolve: (value) => {
          this.inStreams.delete(id);
          this.releaseSlot();
          resolve(value as T);
        },
        reject: (error) => {
          this.inStreams.delete(id);
          this.releaseSlot();
          reject(error);
        },
        timer,
      });

      this.send({ t: 'req', id, method, params, stream: true });
    });
  }

  /**
   * 发送控制帧（`hello` / `pong` 等非 req/res 帧）。
   *
   * 供握手与心跳使用；业务调用一律走 {@link call}。
   */
  sendControl(frame: Frame): void {
    this.send(frame);
  }

  /**
   * 等待一个满足条件的控制帧。
   *
   * 用于握手（等 `hello-ok` / `hello-error`）。通道关闭时以 `ENV_OFFLINE` 拒绝。
   *
   * @param predicate - 命中条件
   * @param timeoutMs - 等待超时，缺省用通道默认值
   */
  nextControl(predicate: (frame: Frame) => boolean, timeoutMs?: number): Promise<Frame> {
    return new Promise<Frame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.controlWaiter = undefined;
        reject(new WireRpcError({ code: 'RPC_TIMEOUT', message: 'handshake timed out' }));
      }, timeoutMs ?? this.defaultTimeoutMs);
      timer.unref?.();

      this.controlWaiter = {
        predicate,
        timer,
        resolve: (frame) => {
          clearTimeout(timer);
          this.controlWaiter = undefined;
          resolve(frame);
        },
        reject: (error) => {
          clearTimeout(timer);
          this.controlWaiter = undefined;
          reject(error);
        },
      };
    });
  }

  /** 关闭通道（幂等）。 */
  close(code?: number, reason?: string): void {
    if (this.closedFlag) return;
    this.transport.close(code, reason);
    this.handleClose({ code, reason });
  }

  /** 收到一帧：分发到 pending / handler / control。 */
  private onMessage(data: string): void {
    const decoded = decodeFrame(data);
    if (!decoded.ok) {
      // 协议层错误无法定位到具体调用，只能整体断开：继续使用会让双端认知漂移
      this.close(1002, decoded.error.message);
      return;
    }

    const frame = decoded.frame;

    switch (frame.t) {
      case 'res': {
        const pending = this.pending.get(frame.id);
        if (!pending) return; // 迟到的响应（已超时）直接丢弃
        clearTimeout(pending.timer);
        this.pending.delete(frame.id);
        if (frame.ok) pending.resolve(frame.result);
        else pending.reject(new WireRpcError(frame.error));
        break;
      }
      case 'stream': {
        this.handleStreamChunk(frame);
        break;
      }
      case 'stream-ack': {
        const out = this.outStreams.get(frame.id);
        if (!out) return; // 迟到或已结束
        out.acked = Math.max(out.acked, frame.bytes);
        for (const wake of out.waiters.splice(0)) wake();
        break;
      }
      case 'stream-close': {
        const out = this.outStreams.get(frame.id);
        if (!out) return;
        out.closed = true;
        for (const wake of out.waiters.splice(0)) wake();
        break;
      }
      case 'req': {
        void this.handleRequest(frame);
        break;
      }
      case 'ping':
        this.send({ t: 'pong' });
        break;
      case 'pong':
        this.deliverControl(frame);
        break;
      default: {
        // 控制帧交给等待者（握手、心跳探测）
        this.deliverControl(frame);
        break;
      }
    }
  }

  /** 把控制帧交给等待者（若有命中）。 */
  private deliverControl(frame: Frame): void {
    if (this.controlWaiter?.predicate(frame)) {
      this.controlWaiter.resolve(frame);
    }
  }

  /** 执行一个入站请求并回写响应。 */
  private async handleRequest(frame: Extract<Frame, { t: 'req' }>): Promise<void> {
    const handler = this.handlers.get(frame.method);
    if (!handler) {
      this.send({
        t: 'res',
        id: frame.id,
        ok: false,
        error: { code: 'UNKNOWN_METHOD', message: `unknown method: ${frame.method}` },
      });
      return;
    }

    const out: OutStream = { sent: 0, acked: 0, nextSeq: 0, closed: false, waiters: [] };
    if (frame.stream === true) this.outStreams.set(frame.id, out);

    const context: WireCallContext = {
      id: frame.id,
      stream: frame.stream === true,
      get aborted() {
        return out.closed;
      },
      emit: async (chunk, emitOptions) => {
        if (frame.stream !== true) {
          throw new WireRpcError({
            code: 'INTERNAL',
            message: `handler for ${frame.method} emitted a chunk on a non-stream request`,
          });
        }
        await this.waitForWindow(out);
        if (out.closed) {
          throw new WireRpcError({ code: 'CANCELLED', message: 'caller closed the stream' });
        }

        const binary = typeof chunk !== 'string';
        const text = binary ? toBase64(chunk) : chunk;
        out.sent += binary ? chunk.length : Buffer.byteLength(chunk, 'utf8');
        this.send({
          t: 'stream',
          id: frame.id,
          seq: out.nextSeq++,
          stream: emitOptions?.stream ?? 'stdout',
          chunk: text,
          ...(binary ? { encoding: 'base64' as const } : {}),
        });
      },
    };

    try {
      const result = await handler(frame.params, context);
      this.send({ t: 'res', id: frame.id, ok: true, result });
    } catch (error) {
      this.send({ t: 'res', id: frame.id, ok: false, error: toWireError(error) });
    } finally {
      this.outStreams.delete(frame.id);
    }
  }

  /**
   * 收到一块流数据。
   *
   * 只认自己登记过的入站流：迟到块（调用已超时/结束）直接丢弃，与迟到 `res`
   * 同一处理方式——这时再抛错只会让排障更难。
   */
  private handleStreamChunk(frame: Extract<Frame, { t: 'stream' }>): void {
    const stream = this.inStreams.get(frame.id);
    if (!stream) return;
    const pending = this.pending.get(frame.id);
    // 有进展就不算超时：长命令的每一块都在刷新计时
    pending?.timer.refresh();

    const encoding = frame.encoding ?? 'utf8';
    stream.bytes +=
      encoding === 'base64'
        ? Buffer.from(frame.chunk, 'base64').length
        : Buffer.byteLength(frame.chunk, 'utf8');

    // onChunk 同步抛错也要走同一条收尾路径：不能让它穿透 onMessage
    const consumed = ((): Promise<void> | void => {
      try {
        return stream.onChunk({ seq: frame.seq, stream: frame.stream, text: frame.chunk, encoding });
      } catch (error) {
        return Promise.reject(error);
      }
    })();

    void Promise.resolve(consumed)
      .then(() => {
        if (stream.closed) return;
        this.send({ t: 'stream-ack', id: frame.id, bytes: stream.bytes });
      })
      .catch(() => {
        // 消费方自己出错：要求对面收尾，但调用本身等待最终的 res（其中会带错误）
        stream.closed = true;
        this.send({ t: 'stream-close', id: frame.id, reason: 'consumer_error' });
      });
  }

  /**
   * 等到窗口可用。
   *
   * 未确认字节达到窗口就挂起，由 `stream-ack` 唤醒；通道关闭或调用方要求收尾时
   * 立即以对应错误返回，避免生产侧无限挂住。
   *
   * @param out - 出站流状态
   */
  private async waitForWindow(out: OutStream): Promise<void> {
    while (out.sent - out.acked >= this.streamWindowBytes) {
      if (out.closed) {
        throw new WireRpcError({ code: 'CANCELLED', message: 'caller closed the stream' });
      }
      if (this.closedFlag) {
        throw new WireRpcError({ code: 'ENV_OFFLINE', message: 'channel closed' });
      }
      await new Promise<void>((resolve) => out.waiters.push(resolve));
    }
  }

  /** 关闭处理：拒绝所有在途调用并通知监听者。 */
  private handleClose(info: WireCloseInfo): void {
    if (this.closedFlag) return;
    this.closedFlag = true;

    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new WireRpcError({ code: 'ENV_OFFLINE', message: info.reason ?? 'channel closed' }));
    }
    this.pending.clear();
    this.inStreams.clear();
    for (const [, out] of this.outStreams) {
      out.closed = true;
      for (const wake of out.waiters.splice(0)) wake();
    }
    this.outStreams.clear();

    // 释放排队中的调用，让它们各自以「已关闭」失败，而不是永远挂着
    for (const wake of this.waiters.splice(0)) wake();

    // 握手等待者也要立刻失败，否则 accept() 会白等到超时
    this.controlWaiter?.reject(new WireRpcError({ code: 'ENV_OFFLINE', message: info.reason ?? 'channel closed' }));

    for (const listener of this.closeListeners) listener(info);
  }

  /** 发送一帧；底层已关闭时静默忽略（关闭语义由 handleClose 统一处理）。 */
  private send(frame: Frame): void {
    if (this.closedFlag) return;
    try {
      this.transport.send(encodeFrame(frame));
    } catch {
      this.handleClose({ reason: 'send failed' });
    }
  }

  /** 取一个在途名额，满则排队。 */
  private async acquireSlot(): Promise<void> {
    if (this.inflightOut < this.maxInflight) {
      this.inflightOut += 1;
      return;
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    if (this.closedFlag) {
      throw new WireRpcError({ code: 'ENV_OFFLINE', message: 'channel closed' });
    }
    this.inflightOut += 1;
  }

  /** 归还名额并唤醒第一个排队者。 */
  private releaseSlot(): void {
    this.inflightOut = Math.max(0, this.inflightOut - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}

/** 把任意抛出物归一化为 {@link WireError}，保留已知错误码。 */
function toWireError(error: unknown): WireError {
  if (error instanceof WireRpcError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && isWireErrorCode(code)) {
      return { code, message: error.message };
    }
    return { code: 'INTERNAL', message: error.message };
  }
  return { code: 'INTERNAL', message: String(error) };
}

/** 已知错误码白名单，防止把 Node 的 `ENOENT` 之类的 code 直接塞进协议。 */
const KNOWN_CODES = new Set<string>([
  'OUTSIDE_WORKSPACE',
  'NOT_FOUND',
  'TIMEOUT',
  'BLOCKED',
  'CANCELLED',
  'UNAUTHORIZED',
  'ENV_OFFLINE',
  'RPC_TIMEOUT',
  'PROTOCOL_VERSION',
  'UNKNOWN_METHOD',
  'INTERNAL',
]);

function isWireErrorCode(code: string): code is WireErrorCode {
  return KNOWN_CODES.has(code);
}
