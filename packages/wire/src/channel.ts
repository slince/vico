// @vico/wire - 对称 RPC 通道：双端都可发 req 的请求/响应关联与超时控制

import { decodeFrame, encodeFrame } from './codec.js';
import type { Frame, StreamChunk, WireError, WireErrorCode } from './protocol.js';
import type { WireCloseInfo, WireTransport } from './transport.js';

/**
 * 流窗口默认值（字节）。
 *
 * 未确认字节达到窗口，`stream.write` 就挂起等 `stream-ack`。1 MiB 够吃下一次
 * `ls -R` 之类的突发输出，又不会让 ws 缓冲里堆几十 MB。
 */
const DEFAULT_STREAM_WINDOW_BYTES = 1_048_576;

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
 * 开一条流的选项。
 *
 * `id` 由发起方自己决定：它只是这条流的名字，跟 `req` / `res` 无关。两个方向
 * 都靠它路由，所以一条连接上可以同时有多条流、各自方向互不相干。
 */
export interface WireOpenStreamOptions {
  /** 流名，缺省自动分配；想和某次调用对齐时（如终端）由调用方显式给 */
  id?: string;
  /** 总长度提示，可选 */
  bytes?: number;
}

/**
 * 一条字节流（发送侧）。
 *
 * 由 {@link WireChannel.openStream} 或处理器上下文的 `openStream` 创建；对面
 * 通过 `onStream` 收到 `open` / `chunk` / `end` 三类事件。流不死绑任何调用：
 * 终端这类长会话就靠它跑输入、输出两个方向的字节。
 */
export interface WireStream {
  /** 流名 */
  readonly id: string;
  /**
   * 写一块：字符串走内联 `stream-chunk`，`Uint8Array` 走二进制车道（不 base64）。
   *
   * 未确认字节到窗口时挂起，直到对面 `stream-ack`。**请 `await` 它**，压力才能
   * 传回生产侧（例如暂停读子进程 stdout）。用法错误同步抛，只有等窗口是异步的。
   */
  write(chunk: StreamChunk): Promise<void>;
  /** 结束这条流（幂等） */
  end(): void;
  /** 是否已结束（自己被 end、对面 ack 完通道关闭都算） */
  readonly closed: boolean;
}

/**
 * 收到的流事件。
 *
 * 三件事严格按到达顺序派发：`open` → 若干 `chunk` → `end`。同一 id 的事件不会
 * 与其他流交叉，但不同 id 之间可以随便交错。
 */
export type WireStreamEvent =
  | { type: 'open'; id: string; bytes?: number }
  | { type: 'chunk'; id: string; chunk: StreamChunk }
  | { type: 'end'; id: string };

/**
 * 方法处理器收到的调用上下文。
 *
 * 处理器想回传过程内容时用 `openStream()`：它默认以本次调用 id 作为流名，正好
 * 对上调用方的 `call(..., { onStream })`。
 */
export interface WireCallContext {
  /** 本次调用 id */
  id: string;
  /** 开一条流；缺省用本次调用 id 作流名 */
  openStream: (options?: Omit<WireOpenStreamOptions, 'id'>) => WireStream;
}

/** 方法处理器：参数与返回值都是已解码的 JSON 结构。 */
export type WireHandler = (
  params: unknown,
  context: WireCallContext,
) => unknown | Promise<unknown>;

/** 发起调用的选项。 */
export interface WireCallOptions {
  /** 本次调用超时，缺省用通道默认值 */
  timeoutMs?: number;
  /** 拿到本次请求 id 后回调，供取消类接口（如 `bash.cancel`）引用 */
  onRequestId?: (id: string) => void;
  /**
   * 收本次调用在流上回的字节（流名与请求 id 相同，处理器用 `ctx.openStream()`）。
   *
   * 返回 Promise 会被 await 后再 ack，消费慢就自然压住生产侧。给了它之后超时
   * 语义变成「无进展」：每收到一块就重置计时，长命令因此没有总时长上限。
   */
  onStream?: (chunk: StreamChunk) => void | Promise<void>;
}

/** 通道构造参数。 */
export interface WireChannelOptions {
  transport: WireTransport;
  /** 单次调用默认超时，缺省 30s */
  defaultTimeoutMs?: number;
  /** 单通道最大在途请求数，缺省 8；超出排队而非直接失败 */
  maxInflight?: number;
  /** 单条流的窗口（字节），缺省 1 MiB；越小背压越紧、越不容易把数据堆在缓冲里 */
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

/** 入站流的消费侧。 */
interface InStream {
  /** 绑定的消费回调（`call(..., { onStream })` 用）；不绑就走全局 `onStream` 监听 */
  sink?: (chunk: StreamChunk) => void | Promise<void>;
  /** 已消费字节数（累计），直接回给对面做流控 */
  consumed: number;
}

/** 出站流的发送侧。 */
interface OutStream {
  /** 已发送字节（累计） */
  sent: number;
  /** 对面已确认字节（累计） */
  acked: number;
  /** 等窗口的挂起者 */
  waiters: (() => void)[];
  /** 是否已由我方 end */
  ended: boolean;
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

  /** 入站流：`流名 → 消费状态` */
  private readonly inStreams = new Map<string, InStream>();

  /** 出站流：`流名 → 发送状态` */
  private readonly outStreams = new Map<string, OutStream>();

  /** 全局流监听（未绑定 sink 的流都派发到这里） */
  private readonly streamListeners: ((event: WireStreamEvent) => void | Promise<void>)[] = [];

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
  onClose(listener: (info: WireCloseInfo) => void): () => void {
    this.closeListeners.push(listener);
    return () => {
      const index = this.closeListeners.indexOf(listener);
      if (index >= 0) this.closeListeners.splice(index, 1);
    };
  }

  /**
   * 发起一次调用。
   *
   * 想让被调方把过程内容边跑边回（长命令输出、文件内容）时传 `onStream`：通道会
   * 以本次请求 id 作为流名占一个位置，处理器那边用 `ctx.openStream()`（缺省就是
   * 这个 id）对齐。协议层没有额外的开关——流是独立帧，跑不跑流由处理器自己决定。
   *
   * @param method - 方法名，取值见 `WIRE_METHODS`
   * @param params - 方法参数（可 JSON 序列化）
   * @param options - 超时、请求 id 回调、流消费回调
   * @returns 对端返回的结果
   */
  async call<T = unknown>(method: string, params?: unknown, options?: WireCallOptions): Promise<T> {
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
        this.inStreams.delete(id);
        this.releaseSlot();
        const message =
          options?.onStream && timeoutMs === this.defaultTimeoutMs
            ? `call ${method} made no progress for ${timeoutMs}ms`
            : `call ${method} timed out after ${timeoutMs}ms`;
        reject(new WireRpcError({ code: 'RPC_TIMEOUT', message }));
      }, timeoutMs);
      // 超时定时器不应拖住进程退出（测试、CLI 场景）
      timer.unref?.();

      // 先占流槽再发 req：处理器可能立刻就开流写第一块
      if (options?.onStream) {
        this.inStreams.set(id, { sink: options.onStream, consumed: 0 });
      }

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

      this.send({ t: 'req', id, method, params });
    });
  }

  /**
   * 注册全局流监听：所有没被 {@link call} 绑定消费回调的流，都按事件派发到这里。
   *
   * 终端这类没有 `req` 的长会话走这条路：对面 `openStream()` 一开流，这里就收到
   * `open`，随后是 `chunk`、`end`。回调返回 Promise 会被 await 后再 ack，所以
   * 「消费慢」会自然压住生产侧。
   *
   * @param listener - 事件监听；多个监听按注册顺序调用
   */
  onStream(listener: (event: WireStreamEvent) => void | Promise<void>): () => void {
    this.streamListeners.push(listener);
    // 返回注销函数：同一条通道上会挂多个消费者（例如每个终端一个），不能只加不减
    return () => {
      const index = this.streamListeners.indexOf(listener);
      if (index >= 0) this.streamListeners.splice(index, 1);
    };
  }

  /**
   * 开一条流，返回发送句柄。
   *
   * 流与 `req` / `res` 完全解耦，任何一端、任何时刻都能开；一条连接上可以同时有
   * 多条流（终端就是「输入一条 + 输出一条」）。`id` 由发起方决定，对面靠它路由。
   *
   * @param options - 流名（缺省自动分配）与总长度提示
   * @returns 流句柄
   */
  openStream(options: WireOpenStreamOptions = {}): WireStream {
    if (this.closedFlag) {
      throw new WireRpcError({ code: 'ENV_OFFLINE', message: 'channel closed' });
    }

    const id = options.id ?? `s${++this.seq}`;
    if (this.outStreams.has(id)) {
      throw new WireRpcError({ code: 'INTERNAL', message: `stream already open: ${id}` });
    }

    const out: OutStream = { sent: 0, acked: 0, waiters: [], ended: false };
    this.outStreams.set(id, out);

    this.send({
      t: 'stream-open',
      id,
      ...(options.bytes !== undefined ? { bytes: options.bytes } : {}),
    });

    // 对象字面量里的 getter 会遮蔽 this，先抓住通道本身
    const channel = this;

    return {
      id,
      get closed() {
        return out.ended || channel.closedFlag;
      },
      // 用法错误（已 end）同步抛，别变成一条没人 await 的 rejection
      write: (chunk) => {
        if (out.ended) {
          throw new WireRpcError({ code: 'INTERNAL', message: `stream already ended: ${id}` });
        }
        return this.writeStreamChunk(id, out, chunk);
      },
      end: () => {
        if (out.ended) return;
        out.ended = true;
        this.send({ t: 'stream-end', id });
        // 对面不会再来 ack 了，挂起的写直接放行（后续 write 会因 ended 报错）
        for (const wake of out.waiters.splice(0)) wake();
        this.outStreams.delete(id);
      },
    };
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
      case 'stream-open': {
        // 流名可能已经被 call 预占（sink 已就位），也可能是一条独立的长会话
        const state = this.inStreams.get(frame.id) ?? { consumed: 0 };
        this.inStreams.set(frame.id, state);
        this.pending.get(frame.id)?.timer.refresh();
        if (!state.sink) {
          this.dispatchStreamEvent(
            frame.bytes !== undefined
              ? { type: 'open', id: frame.id, bytes: frame.bytes }
              : { type: 'open', id: frame.id },
          );
        }
        break;
      }
      case 'stream-chunk': {
        if ('text' in frame) this.deliverStream(frame.id, frame.text, Buffer.byteLength(frame.text, 'utf8'));
        else this.awaitingBinary = { id: frame.id, len: frame.len };
        break;
      }
      case 'stream-ack': {
        const out = this.outStreams.get(frame.id);
        if (!out) return; // 迟到或已结束
        out.acked = Math.max(out.acked, frame.bytes);
        for (const wake of out.waiters.splice(0)) wake();
        break;
      }
      case 'stream-end': {
        const state = this.inStreams.get(frame.id);
        if (!state) return;
        this.pending.get(frame.id)?.timer.refresh();
        this.inStreams.delete(frame.id);
        if (!state.sink) this.dispatchStreamEvent({ type: 'end', id: frame.id });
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

    const context: WireCallContext = {
      id: frame.id,
      // 缺省用调用 id 作流名：调用方 call(..., { onStream }) 就是按这个对上号的
      openStream: (options) =>
        this.openStream({ ...options, id: frame.id }),
    };

    try {
      const result = await handler(frame.params, context);
      this.send({ t: 'res', id: frame.id, ok: true, result });
    } catch (error) {
      this.send({ t: 'res', id: frame.id, ok: false, error: toWireError(error) });
    }
  }

  /**
   * 真正把一块字节写出去，必要时先等窗口。
   *
   * 用法错误（流已 end）同步抛，只有等窗口是异步的——这样 handler 忘了 await
   * 也不会变成一条没人处理的 rejection。
   *
   * @param id - 流名
   * @param out - 发送状态
   * @param chunk - 文本或字节
   */
  private async writeStreamChunk(id: string, out: OutStream, chunk: StreamChunk): Promise<void> {
    if (out.ended) {
      throw new WireRpcError({ code: 'INTERNAL', message: `stream already ended: ${id}` });
    }

    const size = typeof chunk === 'string' ? Buffer.byteLength(chunk, 'utf8') : chunk.length;
    await this.waitForStreamWindow(out, size);

    if (out.ended) {
      // 等窗口期间被 end 了：这块直接丢，别让调用方以为还在传
      throw new WireRpcError({ code: 'INTERNAL', message: `stream already ended: ${id}` });
    }

    out.sent += size;
    if (typeof chunk === 'string') {
      this.send({ t: 'stream-chunk', id, text: chunk });
      return;
    }
    // 先声明长度，再发二进制本体：两条消息紧挨着，顺序由传输保证
    this.send({ t: 'stream-chunk', id, len: size });
    this.sendRaw(chunk);
  }

  /**
   * 等窗口：未确认字节 + 本块超过窗口就挂起。
   *
   * 单块本身就大于窗口时放行（`inFlight === 0` 的情况），否则永远发不出去、
   * 直接死锁。窗口按流各自独立，所以一条大流不会把另一条流（比如终端输入）堵住。
   *
   * @param out - 该条流的发送状态
   * @param size - 即将发送的字节数
   */
  private async waitForStreamWindow(out: OutStream, size: number): Promise<void> {
    for (;;) {
      if (this.closedFlag) {
        throw new WireRpcError({ code: 'ENV_OFFLINE', message: 'channel closed' });
      }
      const inFlight = out.sent - out.acked;
      if (inFlight === 0 || inFlight + size <= this.streamWindowBytes) return;
      await new Promise<void>((resolve) => out.waiters.push(resolve));
    }
  }

  /**
   * 把一块字节交给消费方，消费完成后再 `stream-ack`。
   *
   * ack 带**累计**消费字节：丢一帧不会让计数漂移。消费方抛错也照样 ack——那块
   * 数据已经交出去了，不 ack 只会让生产侧永久挂住。
   *
   * @param id - 流名
   * @param chunk - 内容
   * @param size - 该块字节数
   */
  private deliverStream(id: string, chunk: StreamChunk, size: number): void {
    const state = this.inStreams.get(id);
    if (!state) {
      // 没见过 stream-open 就收到块：边界判断已乱，只能断
      this.close(1002, `stream chunk for unknown stream: ${id}`);
      return;
    }

    this.pending.get(id)?.timer.refresh();

    const ack = () => {
      state.consumed += size;
      this.send({ t: 'stream-ack', id, bytes: state.consumed });
    };

    if (state.sink) {
      let result: void | Promise<void>;
      try {
        result = state.sink(chunk);
      } catch {
        ack();
        return;
      }
      if (result && typeof result.then === 'function') {
        result.then(ack, ack);
        return;
      }
      ack();
      return;
    }

    const results = this.dispatchStreamEvent({ type: 'chunk', id, chunk });
    if (results.length === 0) {
      ack();
      return;
    }
    Promise.allSettled(results).then(ack);
  }

  /**
   * 把事件派给全局监听，返回它们的 Promise（用于等待消费完成后 ack）。
   *
   * @param event - 流事件
   * @returns 监听返回的 Promise 列表
   */
  private dispatchStreamEvent(event: WireStreamEvent): Promise<void>[] {
    const results: Promise<void>[] = [];
    for (const listener of this.streamListeners) {
      try {
        const result = listener(event);
        if (result && typeof result.then === 'function') results.push(result);
      } catch {
        // 监听自己抛错不影响协议，也不影响其他监听
      }
    }
    return results;
  }

  /**
   * 收到二进制消息：必须是某块字节的本体。
   *
   * 没有前置 `stream-chunk { len }` 或长度不符都视为协议错误——这两条是判断「后续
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

    this.deliverStream(awaiting.id, data, data.length);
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
    // 唤醒所有等窗口的写：让它们抛 ENV_OFFLINE，而不是永久挂住
    for (const [, out] of this.outStreams) {
      out.ended = true;
      for (const wake of out.waiters.splice(0)) wake();
    }
    this.outStreams.clear();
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
