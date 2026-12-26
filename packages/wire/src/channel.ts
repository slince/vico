// @vico/wire - 对称 RPC 通道：双端都可发 req 的请求/响应关联与超时控制

import { decodeFrame, encodeFrame } from './codec.js';
import type { BlobChunk, Frame, WireError, WireErrorCode } from './protocol.js';
import type { WireCloseInfo, WireTransport } from './transport.js';

/**
 * 载荷窗口默认值（字节）。
 *
 * 未确认字节达到窗口，`writeBlob.write` 就挂起等 `blob-ack`。1 MiB 够吃下一次
 * `ls -R` 之类的突发输出，又不会让 ws 缓冲里堆几十 MB。
 */
const DEFAULT_BLOB_WINDOW_BYTES = 1_048_576;

/** 默认单次调用超时（毫秒）。 */
const DEFAULT_TIMEOUT_MS = 30_000;

/** 默认单通道最大在途请求数。 */
const DEFAULT_MAX_INFLIGHT = 8;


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
 * `blob` 只在调用方声明了 `blob: true` 时可用；否则三个方法都抛错。
 */
export interface WireCallContext {
  /** 本次调用 id */
  id: string;
  /** 调用方是否声明了 `blob: true`（愿意接收载荷） */
  blob: boolean;
  /**
   * 载荷回传：先 `open()`，再任意次 `write()`，最后 `end()`。
   *
   * 文本走内联 `blob-chunk`；`Uint8Array` 走二进制车道（不 base64）。
   * 必须按这个顺序调用——`write` 之前没 `open` 会抛错，`res` 之前没 `end` 由通道补发。
   */
  writeBlob: {
    /** 开一条载荷流；`bytes` 是总长度提示（可选） */
    open: (options?: { bytes?: number }) => void;
    /**
     * 写一块载荷：字符串内联，字节走二进制车道。
     *
     * 未确认字节到窗口时会挂起，直到调用方 `blob-ack`。**请 `await` 它**，
     * 压力才能传回生产侧（例如暂停读子进程 stdout）。
     */
    write: (chunk: BlobChunk) => Promise<void>;
    /** 结束载荷流 */
    end: () => void;
  };
}

/** 方法处理器：参数与返回值都是已解码的 JSON 结构。 */
export type WireHandler = (
  params: unknown,
  context: WireCallContext,
) => unknown | Promise<unknown>;

/** 载荷调用的接收选项。 */
export interface CallBlobOptions {
  /**
   * 每收到一块就回调，按到达顺序调用（文本原样、字节为 `Uint8Array`）。
   *
   * 返回 Promise 会被 await 后再 ack，消费慢就自然压住生产侧。
   */
  onChunk: (chunk: BlobChunk) => void | Promise<void>;
  /**
   * 无进展超时：每收到一块就重置，缺省用通道默认值。
   *
   * 载荷调用没有总时长上限（大文件本来就要传很久），只保证「一直在动」。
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
  /** 载荷窗口（字节），缺省 1 MiB；越小背压越紧、越不容易把数据堆在缓冲里 */
  blobWindowBytes?: number;

  /** 预注册的方法处理器 */
  handlers?: Record<string, WireHandler>;
}

/** 在途请求记录。 */
interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: WireRpcError) => void;
  timer: NodeJS.Timeout;
}

/** 入站载荷状态的消费侧（我是调用方）。 */
interface InBlob {
  onChunk: (chunk: BlobChunk) => void | Promise<void>;
  /** 是否已收到 blob-open */
  opened: boolean;
  /** 已消费字节数（累计），直接回给对面做流控 */
  consumed: number;
}

/** 出站载荷状态的发送侧（我是被调方）。 */
interface OutBlob {
  opened: boolean;
  closed: boolean;
  /** 已发送字节（累计） */
  sent: number;
  /** 对面已确认字节（累计） */
  acked: number;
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

  private readonly blobWindowBytes: number;

  /** 入站载荷：`id → 消费状态`（我是调用方） */
  private readonly inBlobs = new Map<string, InBlob>();

  /** 出站载荷：`id → 发送状态`（我是被调方） */
  private readonly outBlobs = new Map<string, OutBlob>();

  /** 已声明 `len` 但二进制消息还没到的那一块 */
  private awaitingBinary?: { id: string; len: number };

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
    this.blobWindowBytes = Math.max(1, options.blobWindowBytes ?? DEFAULT_BLOB_WINDOW_BYTES);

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
   * 发起一次带载荷的调用。
   *
   * `req` 带 `blob: true`，被调方可以在最终 `res` 之前交回任意多块内容：文本块
   * 内联在 `blob-chunk` 里，字节块走二进制车道（不经 base64）。块按到达顺序交给
   * `onChunk`，调用方自己拼；最终 `res` 仍带元数据（退出码、耗时等）。
   *
   * 超时语义是「无进展」：每收到一块就重置计时。载荷可能很大，不做总时长上限，
   * 硬上限由方法自己负责。
   *
   * @param method - 方法名
   * @param params - 方法参数
   * @param options - 消费回调与超时
   * @returns 最终结果（与普通 `call` 一致）
   */
  async callBlob<T = unknown>(
    method: string,
    params: unknown,
    options: CallBlobOptions,
  ): Promise<T> {
    if (this.closedFlag) {
      throw new WireRpcError({ code: 'ENV_OFFLINE', message: 'channel closed' });
    }
    await this.acquireSlot();

    const id = `b${++this.seq}`;
    const idleTimeoutMs = options.idleTimeoutMs ?? this.defaultTimeoutMs;
    // 回调在发帧前触发：调用方可能立刻就发 cancel
    options.onRequestId?.(id);

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.inBlobs.delete(id);
        this.releaseSlot();
        reject(
          new WireRpcError({
            code: 'RPC_TIMEOUT',
            message: `${method} made no progress for ${idleTimeoutMs}ms`,
          }),
        );
      }, idleTimeoutMs);
      timer.unref?.();

      this.inBlobs.set(id, { onChunk: options.onChunk, opened: false, consumed: 0 });

      this.pending.set(id, {
        resolve: (value) => {
          this.inBlobs.delete(id);
          this.releaseSlot();
          resolve(value as T);
        },
        reject: (error) => {
          this.inBlobs.delete(id);
          this.releaseSlot();
          reject(error);
        },
        timer,
      });

      this.send({ t: 'req', id, method, params, blob: true });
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

  /** 收到一条消息：二进制走载荷车道，文本走协议车道。 */
  private onMessage(data: string | Uint8Array): void {
    if (typeof data !== 'string') {
      this.handleBinary(data);
      return;
    }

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
      case 'blob-open': {
        const sink = this.inBlobs.get(frame.id);
        if (!sink) return; // 迟到或调用方没要载荷：丢弃，与迟到 res 同处理
        sink.opened = true;
        this.pending.get(frame.id)?.timer.refresh();
        break;
      }
      case 'blob-chunk': {
        if ('text' in frame) this.deliverBlobText(frame.id, frame.text);
        else this.awaitingBinary = { id: frame.id, len: frame.len };
        break;
      }
      case 'blob-ack': {
        const out = this.outBlobs.get(frame.id);
        if (!out) return; // 迟到或已结束
        out.acked = Math.max(out.acked, frame.bytes);
        for (const wake of out.waiters.splice(0)) wake();
        break;
      }
      case 'blob-end': {
        const sink = this.inBlobs.get(frame.id);
        if (sink) this.pending.get(frame.id)?.timer.refresh();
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

    const out: OutBlob = { opened: false, closed: false, sent: 0, acked: 0, waiters: [] };
    const wantsBlob = frame.blob === true;
    if (wantsBlob) this.outBlobs.set(frame.id, out);

    const context: WireCallContext = {
      id: frame.id,
      blob: wantsBlob,
      writeBlob: {
        open: (options) => {
          this.assertBlobAllowed(frame.method, wantsBlob, out);
          if (out.opened) {
            throw new WireRpcError({ code: 'INTERNAL', message: 'blob already opened' });
          }
          out.opened = true;
          this.send({
            t: 'blob-open',
            id: frame.id,
            ...(options?.bytes !== undefined ? { bytes: options.bytes } : {}),
          });
        },
        // 用法错误（没 open、已 end、调用方没要载荷）同步抛，别变成一条
        // 没人 await 的 rejected promise；只有等窗口才是异步的
        write: (chunk) => {
          this.assertBlobAllowed(frame.method, wantsBlob, out);
          if (!out.opened) {
            throw new WireRpcError({
              code: 'INTERNAL',
              message: 'write blob before opening it',
            });
          }
          if (out.closed) {
            throw new WireRpcError({ code: 'INTERNAL', message: 'blob already ended' });
          }
          return this.writeBlobChunk(frame.id, out, chunk);
        },
        end: () => {
          if (!out.opened || out.closed) return;
          out.closed = true;
          this.send({ t: 'blob-end', id: frame.id });
        },
      },
    };

    try {
      const result = await handler(frame.params, context);
      // handler 忘了 end：通道补一条，避免调用方永久「还没结束」
      if (wantsBlob && out.opened && !out.closed) {
        out.closed = true;
        this.send({ t: 'blob-end', id: frame.id });
      }
      this.send({ t: 'res', id: frame.id, ok: true, result });
    } catch (error) {
      this.send({ t: 'res', id: frame.id, ok: false, error: toWireError(error) });
    } finally {
      this.outBlobs.delete(frame.id);
    }
  }

  /**
   * 真正把一块载荷发出去，必要时先等窗口。
   *
   * @param id - 调用 id
   * @param out - 发送状态
   * @param chunk - 文本或字节
   */
  private async writeBlobChunk(id: string, out: OutBlob, chunk: BlobChunk): Promise<void> {
    const size = typeof chunk === 'string' ? Buffer.byteLength(chunk, 'utf8') : chunk.length;
    await this.waitForBlobWindow(out, size);

    out.sent += size;
    if (typeof chunk === 'string') {
      this.send({ t: 'blob-chunk', id, text: chunk });
      return;
    }
    // 先声明长度，再发二进制本体：两条消息紧挨着，顺序由传输保证
    this.send({ t: 'blob-chunk', id, len: size });
    this.sendRaw(chunk);
  }

  /**
   * 等窗口：未确认字节 + 本块超过窗口就挂起。
   *
   * 单块本身就大于窗口时放行（`inFlight === 0` 的情况），否则永远发不出去、
   * 直接死锁。
   *
   * @param out - 该次调用的发送状态
   * @param size - 即将发送的字节数
   */
  private async waitForBlobWindow(out: OutBlob, size: number): Promise<void> {
    for (;;) {
      if (this.closedFlag) {
        throw new WireRpcError({ code: 'ENV_OFFLINE', message: 'channel closed' });
      }
      const inFlight = out.sent - out.acked;
      if (inFlight === 0 || inFlight + size <= this.blobWindowBytes) return;
      await new Promise<void>((resolve) => out.waiters.push(resolve));
    }
  }

  /** 载荷调用前置校验：没声明 `blob` 或已经收尾时不允许写。 */
  private assertBlobAllowed(method: string, wantsBlob: boolean, out: OutBlob): void {
    if (!wantsBlob) {
      throw new WireRpcError({
        code: 'INTERNAL',
        message: `handler for ${method} wrote a blob, but the call was not opened with blob: true`,
      });
    }
    if (out.closed) {
      throw new WireRpcError({ code: 'INTERNAL', message: 'blob already ended' });
    }
  }

  /** 交付一块文本载荷（内联在 `blob-chunk` 里）。 */
  private deliverBlobText(id: string, text: string): void {
    const sink = this.inBlobs.get(id);
    if (!sink) return;
    this.deliverBlob(id, sink, text, Buffer.byteLength(text, 'utf8'));
  }

  /**
   * 把一块载荷交给消费方，消费完成后再 `blob-ack`。
   *
   * ack 带**累计**消费字节：丢一帧不会让计数漂移。消费方抛错也照样 ack——
   * 那块数据已经交出去了，不 ack 只会让生产侧永久挂住。
   *
   * @param id - 调用 id
   * @param sink - 消费状态
   * @param chunk - 载荷内容
   * @param size - 该块字节数
   */
  private deliverBlob(id: string, sink: InBlob, chunk: BlobChunk, size: number): void {
    this.pending.get(id)?.timer.refresh();

    const ack = () => {
      sink.consumed += size;
      this.send({ t: 'blob-ack', id, bytes: sink.consumed });
    };

    let result: void | Promise<void>;
    try {
      result = sink.onChunk(chunk);
    } catch {
      ack();
      return;
    }
    if (result && typeof result.then === 'function') {
      result.then(ack, ack);
      return;
    }
    ack();
  }

  /**
   * 收到二进制消息：必须是某块载荷的本体。
   *
   * 没有前置 `blob-chunk { len }` 或长度不符都视为协议错误——这两条是判断「后续
   * 消息边界」的唯一依据，放过去会让整条连接的内容错位。
   *
   * @param data - 二进制内容
   */
  private handleBinary(data: Uint8Array): void {
    const awaiting = this.awaitingBinary;
    if (!awaiting) {
      this.close(1002, 'unexpected binary message');
      return;
    }
    this.awaitingBinary = undefined;

    if (data.length !== awaiting.len) {
      this.close(1002, `binary chunk length mismatch: declared ${awaiting.len}, got ${data.length}`);
      return;
    }

    const sink = this.inBlobs.get(awaiting.id);
    if (!sink) return; // 调用已结束，丢弃
    this.deliverBlob(awaiting.id, sink, data, data.length);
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
    this.inBlobs.clear();
    for (const [, out] of this.outBlobs) {
      out.closed = true;
      for (const wake of out.waiters.splice(0)) wake();
    }
    this.outBlobs.clear();
    this.awaitingBinary = undefined;

    // 释放排队中的调用，让它们各自以「已关闭」失败，而不是永远挂着
    for (const wake of this.waiters.splice(0)) wake();

    // 握手等待者也要立刻失败，否则 accept() 会白等到超时
    this.controlWaiter?.reject(new WireRpcError({ code: 'ENV_OFFLINE', message: info.reason ?? 'channel closed' }));

    for (const listener of this.closeListeners) listener(info);
  }

  /** 发送一帧；底层已关闭时静默忽略（关闭语义由 handleClose 统一处理）。 */
  private send(frame: Frame): void {
    this.sendRaw(encodeFrame(frame));
  }

  /**
   * 原样发送一段数据（字符串走文本车道、字节走二进制车道）。
   *
   * 只有载荷本体需要绕过 `encodeFrame`；其余帧一律走 {@link send}。
   *
   * @param data - 已编码文本或原始字节
   */
  private sendRaw(data: string | Uint8Array): void {
    if (this.closedFlag) return;
    try {
      this.transport.send(data);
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
