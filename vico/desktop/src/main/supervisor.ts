import {spawn, type ChildProcess} from 'node:child_process';
import {createWriteStream, existsSync} from 'node:fs';
import type {WriteStream} from 'node:fs';
import {ensureConfigFile, ensureRuntimeDirs} from './runtime-config';
import {pickPort} from './port';
import {readSettings, type BrowserAccessSettings} from './settings';
import {networkInterfaces} from 'node:os';
import type {VicoPaths} from './paths';
import {buildEnv} from './shell-env';

/** 本机非回环 IPv4 地址（局域网访问时用于拼可访问地址、放行 auth origin） */
function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family !== 'IPv4' || item.internal) continue;
      // 169.254.x.x 是自动私有地址（网线没拿到 DHCP 时的兜底），给了也连不上
      if (item.address.startsWith('169.254.')) continue;
      out.push(item.address);
    }
  }
  return out;
}

export type ServerStatus = 'idle' | 'starting' | 'running' | 'stopped' | 'failed';

export interface BrowserAccessInfo {
  /** 是否允许局域网访问 */
  enabled: boolean;
  /** 当前偏好端口（实际端口见 port） */
  preferredPort: number;
  /** 局域网内可访问的地址（仅开启后才有值；回环地址不给外发，避免误导别人去连自己） */
  urls: string[];
}

export interface RuntimeInfo {
  status: ServerStatus;
  origin: string | null;
  port: number | null;
  pid: number | null;
  packaged: boolean;
  userData: string;
  logsDir: string;
  sharedRoot: string;
  version: string;
  browserAccess: BrowserAccessInfo;
}

/**
 * server 子进程管理。
 *
 * 关键取舍：server 跑在独立子进程（而不是塞进 main），因为终端 PTY、SSE 长连接、
 * esbuild 编译轻应用都会长时间占住事件循环；一旦塞进 main，整个窗口就会卡死。
 * 子进程用 `ELECTRON_RUN_AS_NODE=1` 复用 Electron 自带 Node，省掉内置一份 Node 运行时。
 */
export class ServerSupervisor {
  private child: ChildProcess | null = null;
  private log: WriteStream | null = null;
  private status: ServerStatus = 'idle';
  private port: number | null = null;
  private stopping = false;
  /** 最近一次启动时的局域网访问设置，供 info() 与 IPC 读取 */
  private access: BrowserAccessSettings;

  /** 非预期退出（崩溃）时的回调，用于提示用户 */
  onUnexpectedExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | null = null;

  constructor(private readonly paths: VicoPaths) {
    this.access = readSettings(paths).browserAccess;
  }

  get origin(): string | null {
    return this.port ? `http://127.0.0.1:${this.port}` : null;
  }

  get currentStatus(): ServerStatus {
    return this.status;
  }

  info(version: string): RuntimeInfo {
    return {
      status: this.status,
      origin: this.origin,
      port: this.port,
      pid: this.child?.pid ?? null,
      packaged: !this.paths.useTsx,
      userData: this.paths.userData,
      logsDir: this.paths.logsDir,
      sharedRoot: this.paths.sharedRoot,
      version,
      browserAccess: this.browserAccessInfo(),
    };
  }

  /** 当前局域网可访问地址：只有开启局域网访问时才返回，且只给网卡地址 */
  browserAccessInfo(): BrowserAccessInfo {
    const urls: string[] = [];
    if (this.port && this.access.enabled) {
      for (const ip of lanAddresses()) urls.push(`http://${ip}:${this.port}`);
    }
    return {enabled: this.access.enabled, preferredPort: this.access.port, urls};
  }

  /** 启动并等到 `/health` 就绪，返回 origin */
  async start(): Promise<string> {
    if (this.status === 'running' && this.origin) return this.origin;

    ensureRuntimeDirs(this.paths);
    const configFile = ensureConfigFile(this.paths);

    // 每次启动都重读设置：改开关的路径是「写设置 → restart」，这里自然生效
    this.access = readSettings(this.paths).browserAccess;
    const host = this.access.enabled ? '0.0.0.0' : '127.0.0.1';

    if (!existsSync(this.paths.serverEntry)) {
      this.status = 'failed';
      throw new Error(
        `找不到 server 入口：${this.paths.serverEntry}\n开发态请先执行 pnpm --filter @vico/web build`,
      );
    }
    if (!existsSync(this.paths.webDist)) {
      this.status = 'failed';
      throw new Error(`找不到 web 构建产物：${this.paths.webDist}\n请先执行 pnpm --filter @vico/web build`);
    }

    this.port = await pickPort(this.access.port, host);
    const origin = `http://127.0.0.1:${this.port}`;
    // 窗口始终加载 loopback；开了局域网访问时把网卡地址一并注入，供 auth 的 trustedOrigins 放行
    const publicOrigins = this.access.enabled
      ? [origin, ...lanAddresses().map((ip) => `http://${ip}:${this.port}`)]
      : [origin];
    this.status = 'starting';
    this.stopping = false;

    const args = this.paths.useTsx
      ? ['--import', 'tsx', this.paths.serverEntry]
      : [this.paths.serverEntry];

    this.log = createWriteStream(this.paths.logFile, {flags: 'a'});
    const startedAt = new Date().toISOString();
    this.log.write(`\n=== vico server start ${startedAt} ===\n`);

    const child = spawn(process.execPath, args, {
      cwd: this.paths.serverCwd,
      env: {
        ...buildEnv(),
        ELECTRON_RUN_AS_NODE: '1',
        CONFIG_PATH: configFile,
        VICO_HOST: host,
        VICO_PORT: String(this.port),
        VICO_PUBLIC_ORIGIN: publicOrigins.join(','),
        VICO_WEB_DIST: this.paths.webDist,
        VICO_MIGRATIONS_DIR: this.paths.migrationsDir,
        VICO_SERVER_ROOT: this.paths.serverRoot,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    this.child = child;
    child.stdout?.on('data', (buf: Buffer) => {
      this.log?.write(buf);
      if (!process.env.VICO_QUIET) process.stdout.write(`[server] ${buf}`);
    });
    child.stderr?.on('data', (buf: Buffer) => {
      this.log?.write(buf);
      if (!process.env.VICO_QUIET) process.stderr.write(`[server] ${buf}`);
    });

    child.on('exit', (code, signal) => {
      this.child = null;
      const wasStopping = this.stopping;
      this.status = wasStopping ? 'stopped' : 'failed';
      this.log?.write(`=== vico server exit code=${code} signal=${signal} ===\n`);
      this.log?.end();
      this.log = null;
      if (!wasStopping) this.onUnexpectedExit?.(code, signal);
    });

    await this.waitHealthy(origin, child);
    this.status = 'running';
    return origin;
  }

  private async waitHealthy(origin: string, child: ChildProcess): Promise<void> {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      if (this.child !== child) throw new Error(`server 启动过程中退出，详见日志：${this.paths.logFile}`);
      try {
        const res = await fetch(`${origin}/health`, {signal: AbortSignal.timeout(1500)});
        if (res.ok) return;
      } catch {
        // 还没监听，继续等
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`server 90 秒内未就绪，详见日志：${this.paths.logFile}`);
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    this.status = 'stopped';
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 8000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }

  async restart(): Promise<string> {
    await this.stop();
    return this.start();
  }
}
