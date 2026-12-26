/**
 * 远端终端代理 — 把浏览器 WebSocket 接到 slave daemon 的 pty 上。
 *
 * 屏幕真相在执行侧（daemon 持有 pty + headless 屏幕），本类**不存终端状态**：
 * 打开时 `pty.attach` 拿一份快照，之后只是把两个方向的字节搬来搬去。
 *
 * 流的分工（名字由 `@vico/wire` 的 `pty*StreamId` 约定）：
 * - 输入 `pty.in:<sid>`：这里开，daemon 收；
 * - 输出 `pty.out:<sid>:<gen>`：daemon 开，这里收；
 * - 退出 `pty.exit:<sid>:<gen>`：一次性，一个 JSON 块 `{ code, message? }`。
 */
import {
  parsePtyExitStreamId,
  parsePtyOutputStreamId,
  ptyInputStreamId,
  WIRE_METHODS,
} from '@vico/wire';
import type { PtyAttachResult, WireChannel, WireStream, WireStreamEvent } from '@vico/wire';

/** 代理向上层（WebSocket 路由）抛出的事件 */
export interface RemoteTerminalEvents {
  /** 完整屏幕快照，调用方应让终端 `reset()` 后再写入 */
  onSnapshot(snapshot: string): void;
  /** 增量输出（二进制原样透传，不做编码） */
  onOutput(chunk: Uint8Array): void;
  /** 进程退出（`message` 是给用户看的原因） */
  onExit(code: number, message?: string): void;
  /** 通道断开，代理已不可用 */
  onClosed(): void;
}

/** 建立远端的参数 */
export interface RemoteTerminalOptions {
  channel: WireChannel;
  /** 会话标识，调用方生成；重连要复用同一个值才能拿回同一个 shell */
  sid: string;
  /** shell 工作目录（执行侧那台机器上的路径） */
  cwd: string;
  cols?: number;
  rows?: number;
  events: RemoteTerminalEvents;
}

/** 单次 attach 的超时：spawn shell 正常是毫秒级，给足 15s 兜住冷启动 */
const ATTACH_TIMEOUT_MS = 15_000;

/**
 * 一个远端终端会话（浏览器一侧的句柄）。
 *
 * 生命周期：`open()` → `write()` / `resize()` → `detach()`（保留 shell）或
 * `close()`（杀掉 shell）。
 */
export class RemoteTerminal {
  private readonly options: RemoteTerminalOptions;

  /** 当前接管的输出流代次；旧代的残留帧直接丢弃 */
  private gen = 0;

  private input?: WireStream;

  private unsubscribe?: () => void;

  /** 快照到达前的输出先缓存，避免先写的字被随后的 reset 抹掉 */
  private readonly early: Uint8Array[] = [];

  private ready = false;

  private disposed = false;

  private constructor(options: RemoteTerminalOptions) {
    this.options = options;
  }

  /**
   * 建立代理：先挂监听再 attach（daemon 在 attach 过程中就会开输出流），
   * 拿到快照后回放积压的输出。
   */
  static async open(options: RemoteTerminalOptions): Promise<RemoteTerminal> {
    const terminal = new RemoteTerminal(options);
    await terminal.start();
    return terminal;
  }

  /** 写用户输入 */
  async write(data: string): Promise<void> {
    if (this.disposed) return;
    await this.input?.write(data);
  }

  /** 同步尺寸（失败不致命，下次 fit 会再发一次） */
  async resize(cols: number, rows: number): Promise<void> {
    if (this.disposed) return;
    await this.options.channel
      .call(WIRE_METHODS.ptyResize, { sid: this.options.sid, cols, rows })
      .catch(() => {});
  }

  /** 浏览器断开：保留 shell（由执行侧空闲回收兜底） */
  detach(): void {
    void this.options.channel
      .call(WIRE_METHODS.ptyDetach, { sid: this.options.sid })
      .catch(() => {});
    this.teardown();
  }

  /** 主动关闭：杀掉 shell */
  close(): void {
    void this.options.channel
      .call(WIRE_METHODS.ptyClose, { sid: this.options.sid })
      .catch(() => {});
    this.teardown();
  }

  /** 挂监听 → attach → 建输入流 → 回放积压 */
  private async start(): Promise<void> {
    const { channel, sid, cwd, cols, rows, events } = this.options;

    // 通道断掉时通知上层；这里也顺手注销流监听
    const offClose = channel.onClose(() => {
      if (this.disposed) return;
      events.onClosed();
      this.teardown();
    });

    this.unsubscribe = channel.onStream((event) => this.handleStream(event));

    try {
      const result = await channel.call<PtyAttachResult>(
        WIRE_METHODS.ptyAttach,
        {
          sid,
          cwd,
          ...(cols !== undefined ? { cols } : {}),
          ...(rows !== undefined ? { rows } : {}),
        },
        { timeoutMs: ATTACH_TIMEOUT_MS },
      );

      this.gen = result.gen;
      this.input = channel.openStream({ id: ptyInputStreamId(sid) });

      events.onSnapshot(result.snapshot);
      this.ready = true;
      for (const chunk of this.early.splice(0)) events.onOutput(chunk);
    } catch (error) {
      offClose();
      this.teardown();
      throw error;
    }
  }

  /** 路由执行侧推来的流事件 */
  private handleStream(event: WireStreamEvent): void {
    if (this.disposed || event.type !== 'chunk') return;

    const output = parsePtyOutputStreamId(event.id);
    if (output && output.sid === this.options.sid) {
      // 旧代的残留帧（上一次 attach）直接丢弃
      if (output.gen !== this.gen) return;
      const chunk =
        typeof event.chunk === 'string' ? new TextEncoder().encode(event.chunk) : event.chunk;
      if (this.ready) this.options.events.onOutput(chunk);
      else this.early.push(chunk);
      return;
    }

    const exit = parsePtyExitStreamId(event.id);
    if (exit && exit.sid === this.options.sid && exit.gen === this.gen) {
      try {
        const payload = JSON.parse(String(event.chunk)) as { code?: number; message?: string };
        this.options.events.onExit(payload.code ?? 0, payload.message);
      } catch {
        // 退出流内容坏了也要让界面知道进程没了
        this.options.events.onExit(0);
      }
    }
  }

  /** 释放本地资源（不碰 pty；下面两个公开方法各自决定 detach 还是 close） */
  private teardown(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    try {
      this.input?.end();
    } catch {
      // 通道已断
    }
    this.input = undefined;
  }
}
