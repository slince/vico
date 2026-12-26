import {app} from 'electron';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** 开发态：out/main → vico/desktop → vico → 仓库根 */
const repoRoot = resolve(here, '../../../..');

export interface VicoPaths {
  /** server 入口：开发态走仓库 TS 源码（tsx 运行），打包后走 esbuild 产物 */
  serverEntry: string;
  /** 以 tsx 方式启动（开发态） */
  useTsx: boolean;
  /** server 子进程 cwd（决定 tsx / node_modules 的解析基准） */
  serverCwd: string;
  /** web 构建产物目录，交给 server 静态托管 */
  webDist: string;
  /** drizzle 迁移目录 */
  migrationsDir: string;
  /** server 包根目录（apps/cards 相对路径解析基准） */
  serverRoot: string;
  /** 用户配置与状态目录（~/Library/Application Support/Vico） */
  userData: string;
  configFile: string;
  /** server 日志目录（~/vico/logs） */
  logsDir: string;
  logFile: string;
  /** 知识库 / 会话附件落盘目录（~/vico/data/storage） */
  storageDir: string;
  /** 与 web 版共享的数据根目录（skills / apps / cards / 数据库） */
  sharedRoot: string;
  /** daemon 入口：开发态走 packages/daemon 源码，打包后走 esbuild 产物 */
  daemonEntry: string;
  /** daemon 子进程 cwd（决定 tsx / node_modules 的解析基准） */
  daemonCwd: string;
  /** daemon 日志（~ /vico/logs/daemon.log） */
  daemonLogFile: string;
}

export function resolvePaths(): VicoPaths {
  const packaged = app.isPackaged;
  const resources = process.resourcesPath;
  const userData = app.getPath('userData');
  const sharedRoot = join(homedir(), 'vico');
  /**
   * 配置、日志、附件都放在共享数据根 `~/vico` 下，和数据库、skills、apps 放一起，便于统一备份/迁移。
   * 旧版本放在 userData 下，`ensureConfigFile` / `ensureRuntimeDirs` 会做一次性搬迁（见 runtime-config.ts）。
   */
  const configFile = join(sharedRoot, 'server.config.yaml');
  const logsDir = join(sharedRoot, 'logs');
  const storageDir = join(sharedRoot, 'data/storage');
  const daemonLogFile = join(logsDir, 'daemon.log');

  if (packaged) {
    const runtime = join(resources, 'vico-runtime');
    return {
      serverEntry: join(runtime, 'server.mjs'),
      useTsx: false,
      serverCwd: userData,
      webDist: join(runtime, 'web'),
      migrationsDir: join(runtime, 'drizzle'),
      serverRoot: runtime,
      userData,
      configFile,
      logsDir,
      logFile: join(logsDir, 'server.log'),
      storageDir,
      sharedRoot,
      // daemon 与 server 共用 runtime 目录：ws 等第三方依赖从同一份 node_modules 解析
      daemonEntry: join(runtime, 'vico-daemon.mjs'),
      daemonCwd: runtime,
      daemonLogFile,
    };
  }

  return {
    serverEntry: join(repoRoot, 'vico/server/src/index.ts'),
    useTsx: true,
    serverCwd: join(repoRoot, 'vico/server'),
    webDist: join(repoRoot, 'vico/web/dist'),
    migrationsDir: join(repoRoot, 'vico/server/drizzle'),
    serverRoot: join(repoRoot, 'vico/server'),
    userData,
    configFile,
    logsDir,
    logFile: join(logsDir, 'server.log'),
    storageDir,
    sharedRoot,
    daemonEntry: join(repoRoot, 'packages/daemon/src/cli.ts'),
    daemonCwd: join(repoRoot, 'packages/daemon'),
    daemonLogFile,
  };
}
