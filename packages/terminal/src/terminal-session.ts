/**
 * 单个终端会话 — 维护 pty 进程与 headless 屏幕的保活生命周期。
 *
 * 一个会话（由 sessionKey 唯一标识）对应一个 pty 进程 + headless 屏幕 + 若干
 * follower 连接。进程生命周期与连接解耦：全部连接断开后启动空闲回收，新连接接入
 * 时拿到当前屏幕快照，之后增量推送输出。sessionKey 的语义由调用方定义，本类不感知。
 *
 * **本类不含任何传输格式**：follower 是一组结构化回调，帧的编码（JSON / 二进制 /
 * wire 流）由调用方决定。pty 输出按序投递，投递积压时暂停读 pty，使背压沿
 * 「内核管道 → 子进程」传导，而不是在内存里无限堆缓冲。
 */
import {homedir} from 'node:os';
import {createRequire} from 'node:module';

import {type IPty, spawn} from '@lydell/node-pty';
import type {Terminal as HeadlessTerminal} from '@xterm/headless';
import type {SerializeAddon as SerializeAddonType} from '@xterm/addon-serialize';

import type {Logger} from 'pino';

// @xterm/headless 与 @xterm/addon-serialize 是 CJS 模块且无 exports 字段，
// Node 的 ESM 命名导入无法静态识别其导出，运行时改用 createRequire 拿 CJS 对象
const require = createRequire(import.meta.url);
const {Terminal} = require('@xterm/headless') as typeof import('@xterm/headless');
const {SerializeAddon} = require('@xterm/addon-serialize') as typeof import('@xterm/addon-serialize');

/** 默认终端列数/行数（连接后由调用方按前端尺寸校准） */
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
/** 回放屏幕保留的最大滚动行数 */
const SCROLLBACK = 1000;
/** 无连接时进程保留时长（ms），超时回收避免泄漏 */
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
/** 未投递完的数据块上限，超过就暂停读 pty（背压阀值） */
const BACKLOG_LIMIT = 64;

/**
 * 单个连接（follower）。
 *
 * 只描述「要发生什么」，不描述「怎么编码」。回调返回 Promise 会被 await 后才投递
 * 下一块，所以慢消费者的背压能自然传导回来。
 */
export interface TerminalFollower {
  /** pty 产生一段输出 */
  onOutput(data: string): void | Promise<void>;
  /** 进程退出（`message` 是给用户看的原因，正常退出时省略） */
  onExit(code: number, message?: string): void | Promise<void>;
}

/** attach 的结果。`snapshot` 是当前屏幕的完整序列化内容，供调用方回放。 */
export interface TerminalAttachResult {
  snapshot: string;
  /** 本次 attach 是否新建了进程（false 表示命中保活、复用既有会话） */
  created: boolean;
  cols: number;
  rows: number;
}

/** attach 派生 shell 时的可选参数 */
export interface TerminalAttachOptions {
  /** shell 工作目录，缺省为进程 homedir */
  cwd?: string;
  /** 初始列数/行数，缺省 80x24 */
  cols?: number;
  rows?: number;
}

/**
 * 单个终端会话，持有 pty 进程 + headless 屏幕 + 若干 follower 连接。
 *
 * 由 `TerminalSessionManager` 创建并登记；调用方驱动 attach / input / resize /
 * detach / destroy，不感知 pty / headless 细节。
 */
export class TerminalSession {
  constructor(
    private readonly key: string,
    private readonly logger: Logger,
    /** 会话终结后把自己从管理器注册表移除 */
    private readonly remove: () => void,
  ) {}

  private pty?: IPty;
  private screen?: HeadlessTerminal;
  private serializer?: SerializeAddonType;
  private readonly followers = new Set<TerminalFollower>();
  private idleTimer?: ReturnType<typeof setTimeout>;
  /** 是否已销毁（dispose 幂等 + 阻止退出回调二次广播） */
  private disposed = false;
  /** 有序投递队列：pty 输出必须按序到，且不能并发穿透 */
  private queue: Promise<void> = Promise.resolve();
  /** 队列里还没跑完的任务数，用作暂停读 pty 的判据 */
  private backlog = 0;

  /**
   * 连接建立。已有进程则复用并返回当前屏幕快照；否则派生 shell。
   * spawn 失败返回 `undefined`（调用方应关闭连接）。
   */
  attach(
    follower: TerminalFollower,
    options: TerminalAttachOptions = {},
  ): TerminalAttachResult | undefined {
    if (this.disposed) return undefined;

    // 保活命中：进程仍在，复用会话并回放当前屏幕
    if (this.pty && this.screen && this.serializer) {
      this.followers.add(follower);
      clearTimeout(this.idleTimer);
      this.resumePty();
      return {
        snapshot: this.serializer.serialize(),
        created: false,
        cols: this.screen.cols,
        rows: this.screen.rows,
      };
    }

    const shell = process.env.SHELL || '/bin/bash';
    const cwd = options.cwd || homedir();
    const cols = options.cols || DEFAULT_COLS;
    const rows = options.rows || DEFAULT_ROWS;

    let pty: IPty;
    try {
      pty = spawn(shell, [], {
        name: 'xterm-256color',
        cols,
        rows,
        cwd,
        env: process.env as Record<string, string>,
      });
    } catch (err) {
      this.logger.error({ err, key: this.key }, 'Failed to spawn terminal');
      return undefined;
    }

    // headless 屏幕是会话内容的真身，serializer 负责在重连时序列化完整屏幕
    const screen = new Terminal({
      cols,
      rows,
      scrollback: SCROLLBACK,
      // SerializeAddon.serialize() 需读取 terminal.buffer（proposed API），必须显式启用
      allowProposedApi: true,
    });
    const serializer = new SerializeAddon();
    screen.loadAddon(serializer);

    this.pty = pty;
    this.screen = screen;
    this.serializer = serializer;
    this.followers.add(follower);

    // pty 输出先写入 headless 屏幕（供重连回放），再按序推给所有连接
    pty.onData((data) => {
      screen.write(data);
      this.dispatch((target) => target.onOutput(data));
    });
    pty.onExit(({ exitCode }) => {
      // 已被显式 destroy 时不再二次广播 / 清理
      if (this.disposed) return;
      this.dispatch((target) => target.onExit(exitCode));
      this.dispose();
    });

    return { snapshot: serializer.serialize(), created: true, cols, rows };
  }

  /** 写入用户输入（文本或字节，字节按 UTF-8 解码成 pty 需要的字符串） */
  input(data: string | Uint8Array): void {
    if (this.disposed || !this.pty) return;
    this.pty.write(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
  }

  /** 调整 pty 与屏幕尺寸 */
  resize(cols: number, rows: number): void {
    if (this.disposed || !this.pty || !this.screen) return;
    try {
      this.pty.resize(cols, rows);
    } catch (err) {
      this.logger.warn({ err, key: this.key, cols, rows }, 'Failed to resize terminal');
    }
    this.screen.resize(cols, rows);
  }

  /** 当前尺寸（供重连时对齐） */
  get size(): { cols: number; rows: number } {
    return {
      cols: this.screen?.cols ?? DEFAULT_COLS,
      rows: this.screen?.rows ?? DEFAULT_ROWS,
    };
  }

  /** 连接关闭：仅移除该连接，不终止进程（保活），无连接后启动空闲回收 */
  detach(follower: TerminalFollower): void {
    this.followers.delete(follower);
    if (this.followers.size === 0) this.scheduleIdleReclaim();
  }

  /** 显式销毁会话：通知 follower 退出、终止进程并释放资源 */
  destroy(): void {
    if (this.disposed) return;
    // 显式销毁没有真实退出码，约定 code 0 + 可读原因
    this.dispatch((target) => target.onExit(0, '终端会话已关闭'));
    const pty = this.pty;
    this.dispose();
    try {
      pty?.kill();
    } catch (err) {
      this.logger.warn({ err, key: this.key }, 'Failed to kill terminal pty');
    }
  }

  /**
   * 按序投递给所有连接。
   *
   * 同一会话的投递串成一条链：前一帧没投完不会发下一帧（顺序保证），也不会让
   * 多个连接的写入互相穿插。积压超过 {@link BACKLOG_LIMIT} 时暂停读 pty，
   * 让背压传导到子进程；排空后恢复。
   */
  private dispatch(run: (target: TerminalFollower) => void | Promise<void>): void {
    this.backlog += 1;
    if (this.backlog > BACKLOG_LIMIT) this.pausePty();

    this.queue = this.queue
      .then(async () => {
        // 逐帧广播：单个连接写失败不影响其他连接
        for (const target of [...this.followers]) {
          try {
            await run(target);
          } catch (err) {
            this.logger.warn({ err, key: this.key }, 'Failed to deliver terminal frame');
          }
        }
      })
      .then(
        () => {
          this.backlog -= 1;
          if (this.backlog <= 0 && this.followers.size > 0) this.resumePty();
        },
        () => {
          this.backlog -= 1;
        },
      );
  }

  /** 暂停读取 pty（内核管道会逐渐填满，最终压住子进程写入） */
  private pausePty(): void {
    try {
      this.pty?.pause();
    } catch (err) {
      this.logger.warn({ err, key: this.key }, 'Failed to pause terminal pty');
    }
  }

  /** 恢复读取 pty */
  private resumePty(): void {
    try {
      this.pty?.resume();
    } catch (err) {
      this.logger.warn({ err, key: this.key }, 'Failed to resume terminal pty');
    }
  }

  /** 无连接后启动空闲回收定时器，超时 kill 进程并清理会话 */
  private scheduleIdleReclaim(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.followers.size > 0 || this.disposed) return;
      const pty = this.pty;
      try {
        pty?.kill();
      } catch (err) {
        this.logger.warn({ err, key: this.key }, 'Failed to kill terminal pty');
      }
      this.dispose();
    }, IDLE_TIMEOUT_MS);
  }

  /** 释放会话资源（销毁屏幕、清空状态），并把自己从管理器移除；幂等 */
  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.idleTimer);
    this.screen?.dispose();
    this.pty = undefined;
    this.screen = undefined;
    this.serializer = undefined;
    this.followers.clear();
    this.remove();
  }
}
