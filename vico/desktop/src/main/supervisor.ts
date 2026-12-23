import {spawn, type ChildProcess} from 'node:child_process';
import {createWriteStream, existsSync} from 'node:fs';
import type {WriteStream} from 'node:fs';
import {ensureConfigFile, ensureRuntimeDirs} from './runtime-config';
import {pickFreePort} from './port';
import type {VicoPaths} from './paths';
import {buildEnv} from './shell-env';

export type ServerStatus = 'idle' | 'starting' | 'running' | 'stopped' | 'failed';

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

  /** 非预期退出（崩溃）时的回调，用于提示用户 */
  onUnexpectedExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | null = null;

  constructor(private readonly paths: VicoPaths) {}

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
    };
  }

  /** 启动并等到 `/health` 就绪，返回 origin */
  async start(): Promise<string> {
    if (this.status === 'running' && this.origin) return this.origin;

    ensureRuntimeDirs(this.paths);
    const configFile = ensureConfigFile(this.paths);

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

    this.port = await pickFreePort();
    const origin = `http://127.0.0.1:${this.port}`;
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
        VICO_HOST: '127.0.0.1',
        VICO_PORT: String(this.port),
        VICO_PUBLIC_ORIGIN: origin,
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
