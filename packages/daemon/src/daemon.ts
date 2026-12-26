// @vico/daemon - 常驻守护进程：出站连 hub，注册为可被反向调用的执行环境

import { hostname, platform, homedir } from 'node:os';

import { TerminalSessionManager } from '@vico/terminal';
import pino from 'pino';
import { ENV_CAPABILITY, WireRpcError } from '@vico/wire';
import { connectWire } from '@vico/wire/client';
import type { EnvInfo, WireChannel } from '@vico/wire';
import type { Logger } from 'pino';

import { createExecHandlers } from './handlers.js';
import type { ExecHandlerOptions } from './handlers.js';
import { createPtyHandlers } from './pty.js';
import type { PtyHandlers } from './pty.js';
import { ProcessRunner } from './runner.js';
import { PathWhitelist } from './whitelist.js';

/** 默认重连退避：1s 起步，翻倍至 30s 封顶。 */
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

/**
 * 心跳间隔。
 *
 * master 侧的通道有 30s 空闲判定（任何入站帧都算活跃），而一条 `bash.exec` 可能跑上
 * 一分钟，期间 daemon 一个帧都不发——不心跳就会被当成离线踢掉，长命令白跑。20s 给
 * 一次丢帧留出余量。
 */
const HEARTBEAT_INTERVAL_MS = 20_000;

/** daemon 配置。 */
export interface DaemonOptions extends Omit<ExecHandlerOptions, 'whitelist'> {
  /** hub 的 WebSocket 地址，如 `wss://master.local/api/v1/exec/channel` */
  hubUrl: string;
  /** device token */
  token: string;
  /** 允许访问的根目录；缺省只放行 {@link workspaceRoot} */
  roots?: string[];
  /** 展示名，缺省取主机名 */
  name?: string;
  /** 环境标识；缺省 `host:${hostname}`，同一台机器多开需手动区分 */
  envId?: string;
  /** 断线是否自动重连，缺省 `true` */
  reconnect?: boolean;
  /** 首次建连是否允许失败（轮询场景下 daemon 不该因为 hub 还没起来就退出） */
  retryInitial?: boolean;
  /** 是否提供远端 pty（交互式终端）能力，缺省 `true` */
  pty?: boolean;
  /** 日志器，缺省用进程级 pino（级别取 `VICO_DAEMON_LOG_LEVEL`） */
  logger?: Logger;
}

/**
 * 执行环境守护进程。
 *
 * 生命周期：`start()` 建连并注册处理器 → 连接期间响应 master 的反向调用 →
 * 断线后按退避重连。所有能力都受 {@link PathWhitelist} 约束。
 *
 * **不做的事**：不主动向 hub 发业务请求，不缓存会话状态，不在本地落任何 token。
 * 它只是一条「能执行命令、能读写文件」的管道，语义全在 master 侧。
 */
export class VicoDaemon {
  private readonly options: DaemonOptions;

  private readonly env: EnvInfo;

  /** 在途进程表：停止 daemon 时要把它们一并收掉，避免留下孤儿 shell */
  private readonly runner = new ProcessRunner();

  private channel?: WireChannel;

  private stopped = false;

  private reconnectAttempts = 0;

  private timer?: ReturnType<typeof setTimeout>;

  /** 心跳定时器（长连接存活期间才有值） */
  private heartbeatTimer?: ReturnType<typeof setInterval>;

  /** 日志器 */
  private readonly logger: Logger;

  /** pty 会话管理器（进程级，跨重连保留） */
  private readonly terminals: TerminalSessionManager;

  /** 当前连接上的 pty 处理器（每次建连重建，pty 会话本身不重建） */
  private ptyHandlers?: PtyHandlers;

  constructor(options: DaemonOptions) {
    this.options = options;
    this.logger = options.logger ?? pino({ name: 'vico-daemon', level: process.env.VICO_DAEMON_LOG_LEVEL ?? 'info' });
    this.terminals = new TerminalSessionManager(this.logger);
    this.env = {
      envId: options.envId ?? `host:${hostname()}`,
      name: options.name ?? hostname(),
      platform: platform(),
      home: homedir(),
      workspaceRoot: options.workspaceRoot,
      capabilities:
        options.pty === false
          ? [ENV_CAPABILITY.bash, ENV_CAPABILITY.fs]
          : [ENV_CAPABILITY.bash, ENV_CAPABILITY.fs, ENV_CAPABILITY.pty],
      version: '0.1.0',
    };
  }

  /** 环境描述（握手时上报，也用于日志）。 */
  get envInfo(): EnvInfo {
    return this.env;
  }

  /** 当前通道；未连接时为 `undefined`。 */
  get activeChannel(): WireChannel | undefined {
    return this.channel;
  }

  /**
   * 建连并开始服务。
   *
   * @returns 连接建立后的环境描述
   */
  async start(): Promise<EnvInfo> {
    this.stopped = false;
    await this.connect();
    return this.env;
  }

  /** 停止服务并关闭通道，不再重连。 */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.stopHeartbeat();
    this.runner.cancelAll();
    // 收掉所有 pty，别在退出后留下孤儿 shell
    this.ptyHandlers?.dispose();
    this.ptyHandlers = undefined;
    this.channel?.close(1000, 'daemon stopped');
    this.channel = undefined;
  }

  /** 建一次连接。 */
  private async connect(): Promise<void> {
    const whitelist = new PathWhitelist(
      this.options.roots ?? [this.options.workspaceRoot],
    );

    const handlers = createExecHandlers({
      whitelist,
      workspaceRoot: this.options.workspaceRoot,
      ...(this.options.defaultTimeoutMs !== undefined
        ? { defaultTimeoutMs: this.options.defaultTimeoutMs }
        : {}),
      ...(this.options.allowEnv !== undefined ? { allowEnv: this.options.allowEnv } : {}),
      ...(this.options.fs ? { fs: this.options.fs } : {}),
      runner: this.runner,
    });

    const pty = createPtyHandlers({ manager: this.terminals, whitelist });
    this.ptyHandlers = pty;

    try {
      const channel = await connectWire({
        url: this.options.hubUrl,
        role: 'daemon',
        token: this.options.token,
        env: this.env,
        handlers: { ...handlers, ...pty.handlers },
      });

      pty.bind(channel);
      this.channel = channel;
      this.reconnectAttempts = 0;
      this.startHeartbeat(channel);

      channel.onClose(() => {
        pty.unbind();
        this.stopHeartbeat();
        this.channel = undefined;
        if (!this.stopped) this.scheduleReconnect();
      });
    } catch (error) {
      // 鉴权失败 / 版本不兼容重连没有意义：会无限循环打日志也解决不了问题
      if (error instanceof WireRpcError && error.code === 'UNAUTHORIZED') throw error;

      if (this.options.retryInitial === false) throw error;

      this.scheduleReconnect();
    }
  }

  /**
   * 开始向 hub 发心跳。
   *
   * 只在长连接存活期间跑；断开时清掉，重连后由 `startHeartbeat` 重新起。
   *
   * @param channel - 已握手的通道
   */
  private startHeartbeat(channel: WireChannel): void {
    this.stopHeartbeat();
    const timer = setInterval(() => channel.sendControl({ t: 'ping' }), HEARTBEAT_INTERVAL_MS);
    timer.unref?.();
    this.heartbeatTimer = timer;
  }

  /** 停止心跳。 */
  private stopHeartbeat(): void {
    if (!this.heartbeatTimer) return;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
  }

  /** 安排一次重连（指数退避）。 */
  private scheduleReconnect(): void {
    if (this.stopped || this.options.reconnect === false) return;
    if (this.timer) return;

    const delay = Math.min(RECONNECT_BASE_MS * 2 ** this.reconnectAttempts, RECONNECT_MAX_MS);
    this.reconnectAttempts += 1;

    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.connect();
    }, delay);

    // 不阻止进程退出：daemon 由 supervisor 负责常驻，不该自己挂住事件循环
    this.timer.unref?.();
  }
}
