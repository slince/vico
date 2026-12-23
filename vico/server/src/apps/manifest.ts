/**
 * 轻应用清单（`app.json`）解析 —— 扫描、构建、校验三处共用的一份事实来源。
 *
 * 清单字段解析后统一补齐默认值，避免各调用点重复兜底。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { LightAppManifest } from './types.js';

/** 相对路径解析基准：server 包根目录（与运行时 cwd 无关；桌面端由 VICO_SERVER_ROOT 覆盖） */
export const SERVER_ROOT =
  process.env.VICO_SERVER_ROOT?.trim() || resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** 后端入口候选顺序：优先清单声明，否则按常见文件名探测 */
export const DEFAULT_SERVER_ENTRIES = ['server/index.ts', 'server/index.mjs', 'server/index.js'];

/** `app.json` 校验 schema —— 缺省字段在解析阶段补齐 */
export const appManifestSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9._-]*$/, 'id 只能包含小写字母、数字、点、下划线和中划线，且不能以符号开头'),
  name: z.string().min(1).max(64),
  version: z.string().default('0.0.0'),
  description: z.string().default(''),
  icon: z.string().default('🧩'),
  author: z.string().optional(),
  tags: z.array(z.string()).default([]),
  frontend: z
    .object({
      dist: z.string().default('dist'),
      entry: z.string().default('index.html'),
    })
    .default({ dist: 'dist', entry: 'index.html' }),
  server: z
    .object({
      entry: z.string().optional(),
    })
    .optional(),
  dev: z
    .object({
      url: z.string().optional(),
    })
    .optional(),
});

/** 展开 `~` 前缀并按需解析为绝对路径（相对路径以 server 包根为基准） */
export function expandPath(p: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return resolve(homedir(), p.slice(2));
  return resolve(SERVER_ROOT, p);
}

/** 单个应用目录的清单解析结果 */
export interface ParsedAppManifest {
  manifest: LightAppManifest;
  dir: string;
  /** 清单非法时的原因；存在时该应用不可安装 */
  error?: string;
}

/**
 * 解析一个应用目录的 `app.json`。
 *
 * 目录没有 `app.json` 时返回 null（调用方据此跳过）；清单损坏时仍返回结果，
 * 但带上 `error`，让应用中心能展示「存在但不可安装」。
 *
 * @param dir 应用目录绝对路径
 * @returns 解析结果
 */
export function parseAppManifest(dir: string): ParsedAppManifest | null {
  const manifestPath = resolve(dir, 'app.json');
  if (!existsSync(manifestPath)) return null;

  try {
    const raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const parsed = appManifestSchema.parse(raw);
    if (parsed.id !== basename(dir)) {
      throw new Error(`app.json 中的 id（${parsed.id}）必须与目录名（${basename(dir)}）一致`);
    }
    return { manifest: parsed as LightAppManifest, dir };
  } catch (err) {
    return {
      manifest: {
        id: basename(dir),
        name: basename(dir),
        version: '0.0.0',
        description: '',
        icon: '⚠️',
        tags: [],
      },
      dir,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * 解析后端入口：清单声明优先，否则按常见文件名探测。
 *
 * @param dir 应用目录
 * @param manifest 清单
 * @returns 入口绝对路径；不存在时 undefined
 */
export function resolveServerEntry(
  dir: string,
  manifest: LightAppManifest,
): string | undefined {
  const declared = manifest.server?.entry;
  if (declared) {
    const entry = resolve(dir, declared);
    return existsSync(entry) ? entry : undefined;
  }
  for (const candidate of DEFAULT_SERVER_ENTRIES) {
    const entry = resolve(dir, candidate);
    if (existsSync(entry)) return entry;
  }
  return undefined;
}

/**
 * 解析前端入口文件（`<dist>/<entry>`）的绝对路径，不保证存在。
 *
 * @param dir 应用目录
 * @param manifest 清单
 * @returns 入口文件绝对路径
 */
export function resolveFrontendEntry(dir: string, manifest: LightAppManifest): string {
  return resolve(dir, manifest.frontend?.dist ?? 'dist', manifest.frontend?.entry ?? 'index.html');
}

/**
 * 目录是否是一个可扫描的应用目录（自身是目录且含 `app.json`）。
 *
 * @param dir 候选目录
 * @returns 是则 true
 */
export function isAppDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory() && existsSync(resolve(dir, 'app.json'));
  } catch {
    return false;
  }
}
