import {spawn, type ChildProcess} from 'node:child_process';
import {createWriteStream, mkdirSync} from 'node:fs';
import type {WriteStream} from 'node:fs';
import {homedir, hostname} from 'node:os';
import type {VicoPaths} from './paths';
import {buildEnv} from './shell-env';
import {toHubUrl} from './settings';

export type DaemonStatus = 'idle' | 'starting' | 'online' | 'stopped' | 'failed';

export interface DaemonInfo {
  status: DaemonStatus;
  /** 连的 hub（master 的 exec channel），未配置时为 null */
  hubUrl: string | null;
  pid: number | null;
  envId: string | null;
  logFile: string;
  /** 最近一次失败原因（stderr 摘要），成功上线后清空 */
  lastError: string | null;
}

/** 首次重连退避 1s，翻倍至 30s 封顶 */
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;

/** `vico-daemon: online as <name> (<envId>), workspace <dir>` */
const ONLINE_PATTERN = /vico-daemon: online as .*\(([^)]+)\)/;

/**
 * daemon 子进程管理。
 *
 * 只在 slave 模式下用：本机没有 server，daemon 出站连 master 的 exec channel，
 * 把「执行命令 + 读写文件」两件事提供给 master 反向调用。
 *
 * 为什么也放子进程：daemon 会派生用户命令的 shell，塞进 main 会和窗口抢事件循环；
 * 它单独崩溃时只重启它自己，不该拖着界面一起走。令牌走环境变量而不是 argv，
 * 免得同机 `ps` 就能看到明文。
 */
export class DaemonSupervisor {
  private child: ChildProcess | null = null;
  private log: WriteStream | null = null;
  private status: DaemonStatus = 'idle';
  private hubUrl: string | null = null;
  private envId: string | null = null;
  private lastError: string | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private stopping = false;
  private options: {hubUrl: string; token: string} | null = null;

  /** 连续失败到第 3 次时回调一次，让上层提示用户去看日志 */
  onFailing: ((message: string) => void) | null = null;

  constructor(private readonly paths: VicoPaths) {}

  get currentStatus(): DaemonStatus {
    return this.status;
  }

  info(): DaemonInfo {
    return {
      status: this.status,
      hubUrl: this.hubUrl,
      pid: this.child?.pid ?? null,
      envId: this.envId,
      logFile: this.paths.daemonLogFile,
      lastError: this.lastError,
    };
  }

  /**
   * 启动并常驻。已经连同一个 hub 时直接复用，不重启。
   *
   * @param serverUrl - master 的服务地址（用来推导 `/api/v1/exec/channel`）
   * @param token - 设备令牌
   */
  start(serverUrl: string, token: string): DaemonInfo {
    const hubUrl = toHubUrl(serverUrl);
    if (this.child && this.hubUrl === hubUrl) return this.info();

    void this.stop();
    this.options = {hubUrl, token};
    this.hubUrl = hubUrl;
    this.envId = null;
    this.stopping = false;
    this.attempts = 0;
    this.spawnOnce();
    return this.info();
  }

  private spawnOnce(): void {
    const options = this.options;
    if (!options) return;

    mkdirSync(this.paths.logsDir, {recursive: true});
    this.log ??= createWriteStream(this.paths.daemonLogFile, {flags: 'a'});
    this.log.write(`\n=== vico daemon start ${new Date().toISOString()} ===\n`);

    // 目录白名单：家目录（会话工作区默认映射到这里）+ ~/vico（自己的配置与 skills）
    const args = [
      ...(this.paths.useTsx ? ['--import', 'tsx', this.paths.daemonEntry] : [this.paths.daemonEntry]),
      '--hub-url',
      options.hubUrl,
      '--workspace-root',
      homedir(),
      '--roots',
      [homedir(), this.paths.sharedRoot].join(','),
      '--name',
      hostname(),
    ];

    this.status = 'starting';
    const child = spawn(process.execPath, args, {
      cwd: this.paths.daemonCwd,
      env: {...buildEnv(), ELECTRON_RUN_AS_NODE: '1', VICO_DAEMON_TOKEN: options.token},
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;

    child.stdout?.on('data', (buf: Buffer) => {
      this.log?.write(buf);
      const text = buf.toString();
      const match = ONLINE_PATTERN.exec(text);
      if (match?.[1]) {
        this.status = 'online';
        this.envId = match[1];
        this.attempts = 0;
        this.lastError = null;
      }
      if (!process.env.VICO_QUIET) process.stdout.write(`[daemon] ${text}`);
    });
    child.stderr?.on('data', (buf: Buffer) => {
      this.log?.write(buf);
      this.lastError = buf.toString().trim().slice(0, 500) || this.lastError;
      if (!process.env.VICO_QUIET) process.stderr.write(`[daemon] ${buf}`);
    });

    child.on('exit', (code, signal) => {
      this.child = null;
      this.log?.write(`=== vico daemon exit code=${code} signal=${signal} ===\n`);
      if (this.stopping) {
        this.status = 'stopped';
        return;
      }
      this.status = 'failed';
      this.scheduleRetry();
    });
  }

  private scheduleRetry(): void {
    if (this.stopping || !this.options) return;
    this.attempts += 1;
    if (this.attempts === 3) {
      this.onFailing?.(`daemon 连续 ${this.attempts} 次启动失败：${this.lastError ?? '详见日志'}`);
    }
    const delay = Math.min(RETRY_BASE_MS * 2 ** (this.attempts - 1), RETRY_MAX_MS);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.stopping) this.spawnOnce();
    }, delay);
  }

  /** 停止并关闭通道（daemon 收到 SIGTERM 会先收掉在跑的子进程）。 */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const child = this.child;
    if (child) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill('SIGTERM');
      });
    }
    this.status = 'stopped';
    this.log?.end();
    this.log = null;
  }
}
