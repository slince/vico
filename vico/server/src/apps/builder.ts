/**
 * 轻应用构建与校验 —— 供 CLI（`pnpm app:build`）与 HTTP 接口共用。
 *
 * 构建：在应用目录执行自身 `package.json` 的 `build` 脚本；未声明时回退到 `<runner> exec vite build`。
 * 校验：清单、前端产物、后端入口三件事，产出可读的问题列表（不改任何文件）。
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { LightAppManifest } from './types.js';
import { parseAppManifest, resolveFrontendEntry, resolveServerEntry } from './manifest.js';

/** 构建输出保留的最大字符数（超出只留尾部，前端/日志都不至于爆） */
const MAX_OUTPUT_CHARS = 8000;

/** 包管理器候选（按应用目录内的锁文件判断，缺省 pnpm） */
const RUNNER_LOCKFILES: Array<{ runner: string; file: string }> = [
  { runner: 'pnpm', file: 'pnpm-lock.yaml' },
  { runner: 'yarn', file: 'yarn.lock' },
  { runner: 'npm', file: 'package-lock.json' },
];

/** 单次构建结果 */
export interface AppBuildResult {
  ok: boolean;
  /** 实际执行的命令（可读形式，便于回显与排查） */
  command: string;
  durationMs: number;
  /** 合并后的 stdout + stderr（超长时保留尾部） */
  output: string;
  /** 构建后前端入口文件是否存在 */
  frontendBuilt: boolean;
  /** 前端入口文件绝对路径 */
  entry: string;
}

/** 校验问题级别：error 表示应用不可用，warning 表示可用但有隐患 */
export interface AppVerifyIssue {
  level: 'error' | 'warning';
  message: string;
}

/** 单个应用的校验报告 */
export interface AppVerifyReport {
  id: string;
  dir: string;
  ok: boolean;
  issues: AppVerifyIssue[];
}

/**
 * 判断应用应使用哪个包管理器执行构建。
 *
 * @param dir 应用目录
 * @returns `pnpm` / `yarn` / `npm`
 */
export function detectRunner(dir: string): string {
  for (const { runner, file } of RUNNER_LOCKFILES) {
    if (existsSync(join(dir, file))) return runner;
  }
  return 'pnpm';
}

/**
 * 目录里是否有可构建的前端工程：`package.json` 声明了 `build` 脚本，
 * 或存在 `vite.config.*`（未声明脚本时回退 `vite build`）。
 *
 * @param dir 应用目录
 */
export function hasFrontendProject(dir: string): boolean {
  const pkgPath = join(dir, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
      if (pkg.scripts?.build) return true;
    } catch {
      // 坏掉的 package.json 继续往后探测 vite 配置
    }
  }
  return ['vite.config.ts', 'vite.config.js', 'vite.config.mjs'].some((file) =>
    existsSync(join(dir, file)),
  );
}

/**
 * 在应用目录执行前端构建（不抛错，结果全部走返回值）。
 *
 * @param dir 应用目录绝对路径
 * @param options 超时与输出上限
 * @returns 构建结果
 */
export async function buildApp(
  dir: string,
  options: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<AppBuildResult> {
  const started = Date.now();
  const runner = detectRunner(dir);

  const pkgPath = join(dir, 'package.json');
  let hasBuildScript = false;
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
      hasBuildScript = Boolean(pkg.scripts?.build);
    } catch {
      hasBuildScript = false;
    }
  }

  const args = hasBuildScript ? ['build'] : ['exec', 'vite', 'build'];
  const command = `${runner} ${args.join(' ')}`;
  const parsed = parseAppManifest(dir);
  const entry = parsed ? resolveFrontendEntry(dir, parsed.manifest) : resolve(dir, 'dist/index.html');

  const output = await runCommand(runner, args, dir, {
    timeoutMs: options.timeoutMs ?? 180_000,
    env: options.env,
  });

  return {
    ok: output.ok,
    command,
    durationMs: Date.now() - started,
    output: tail(output.text),
    frontendBuilt: existsSync(entry),
    entry,
  };
}

/**
 * 校验一个应用目录：清单、前端产物、后端入口。
 *
 * 注意：后端入口会被真实 `import()` 一次以确认它导出 `setup(app, ctx)`，
 * 因此模块顶层副作用会执行 —— 只对可信应用调用。
 *
 * @param dir 应用目录绝对路径
 * @returns 校验报告
 */
export async function verifyApp(dir: string): Promise<AppVerifyReport> {
  const issues: AppVerifyIssue[] = [];
  const parsed = parseAppManifest(dir);
  const id = parsed?.manifest.id ?? dir.split(/[\\/]/).pop() ?? dir;

  const report = (): AppVerifyReport => ({
    id,
    dir,
    ok: !issues.some((item) => item.level === 'error'),
    issues,
  });

  if (!parsed) {
    issues.push({ level: 'error', message: '缺少 app.json' });
    return report();
  }
  if (parsed.error) {
    issues.push({ level: 'error', message: `清单非法：${parsed.error}` });
    return report();
  }

  const { manifest } = parsed;

  // 前端产物
  const frontendEntry = resolveFrontendEntry(dir, manifest);
  if (!existsSync(frontendEntry)) {
    const hint = existsSync(join(dir, 'package.json')) || existsSync(join(dir, 'vite.config.ts'))
      ? '请先构建前端（POST /api/v1/apps/:id/build 或 pnpm app:build <id>）'
      : '目录里既没有前端工程也没有 dist，若不需要前端请忽略';
    issues.push({ level: 'error', message: `前端入口缺失：${frontendEntry}；${hint}` });
  }

  // 后端入口
  const serverEntry = resolveServerEntry(dir, manifest);
  if (manifest.server?.entry && !serverEntry) {
    issues.push({
      level: 'error',
      message: `清单声明的后端入口不存在：${manifest.server.entry}`,
    });
  }

  if (serverEntry) {
    if (serverEntry.endsWith('.ts') && process.env.NODE_ENV === 'production') {
      issues.push({
        level: 'warning',
        message: '生产运行时不支持 .ts 入口（仅 tsx 开发态可用），请改为 .js/.mjs',
      });
    }
    try {
      const mtimeMs = statSync(serverEntry).mtimeMs;
      const mod = (await import(`${pathToFileURL(serverEntry).href}?mtime=${mtimeMs}`)) as {
        default?: unknown;
        setup?: unknown;
      };
      const setup = mod.default ?? mod.setup;
      if (typeof setup !== 'function') {
        issues.push({
          level: 'error',
          message: `后端入口 ${serverEntry} 未导出 setup(app, ctx) 函数`,
        });
      }
    } catch (err) {
      issues.push({
        level: 'error',
        message: `后端模块加载失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  } else if (manifest.server) {
    issues.push({ level: 'warning', message: '清单声明了 server 段但找不到入口文件' });
  }

  if (manifest.dev?.url && existsSync(frontendEntry)) {
    issues.push({
      level: 'warning',
      message: `已声明 dev.url（${manifest.dev.url}）且 dist 已构建，开发代理不会生效`,
    });
  }

  return report();
}

/** 执行子进程并合并输出（不抛错） */
function runCommand(
  command: string,
  args: string[],
  cwd: string,
  options: { timeoutMs: number; env?: NodeJS.ProcessEnv },
): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolvePromise) => {
    let text = '';
    const append = (chunk: Buffer) => {
      text += chunk.toString();
    };

    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env: {...process.env, ...options.env},
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      });
    } catch (err) {
      resolvePromise({ok: false, text: `无法启动 ${command}：${String(err)}`});
      return;
    }

    const timer = setTimeout(() => {
      text += `\n构建超时（>${options.timeoutMs}ms），已终止`;
      child.kill('SIGKILL');
    }, options.timeoutMs);

    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    child.on('error', (err) => {
      clearTimeout(timer);
      resolvePromise({ok: false, text: `${text}\n${String(err)}`});
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ok: code === 0, text});
    });
  });
}

/** 只保留输出尾部，避免一个构建刷爆日志 */
function tail(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return `…（省略前 ${text.length - MAX_OUTPUT_CHARS} 字符）\n${text.slice(-MAX_OUTPUT_CHARS)}`;
}

/** 供类型检查使用：清单字段的完整形状 */
export type { LightAppManifest };
