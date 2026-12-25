import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import type {VicoPaths} from './paths';

/**
 * 桌面壳自身的偏好（与 server 配置分开：这些是「怎么起 server」的决定，
 * 只能由主进程读写，server 自己改不了）。
 *
 * 落盘在 ~/vico/desktop.json，跟 server.config.yaml 放在一起便于统一管理。
 */
export interface BrowserAccessSettings {
  /** 是否允许局域网访问（true = 监听 0.0.0.0，false = 只监听 127.0.0.1） */
  enabled: boolean;
  /** 首选端口：空闲就用它，被占用才回落到随机端口 */
  port: number;
}

export interface DesktopSettings {
  browserAccess: BrowserAccessSettings;
}

const DEFAULT_PORT = 3001;

const DEFAULTS: DesktopSettings = {
  browserAccess: {enabled: false, port: DEFAULT_PORT},
};

export function settingsFile(paths: VicoPaths): string {
  return join(paths.sharedRoot, 'desktop.json');
}

export function readSettings(paths: VicoPaths): DesktopSettings {
  const file = settingsFile(paths);
  if (!existsSync(file)) return DEFAULTS;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<DesktopSettings>;
    const access = raw.browserAccess;
    const port = Number(access?.port);
    return {
      browserAccess: {
        enabled: Boolean(access?.enabled),
        // 非法端口（0/NaN/超范围）一律回落默认值，避免把 server 起在奇怪的地方
        port: Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PORT,
      },
    };
  } catch {
    // 文件被写坏时按默认值启动，不让一个坏 JSON 卡住整个应用
    return DEFAULTS;
  }
}

export function writeSettings(paths: VicoPaths, next: DesktopSettings): void {
  const file = settingsFile(paths);
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
}

export function updateBrowserAccess(
  paths: VicoPaths,
  patch: Partial<BrowserAccessSettings>,
): DesktopSettings {
  const current = readSettings(paths);
  const next: DesktopSettings = {
    browserAccess: {...current.browserAccess, ...patch},
  };
  writeSettings(paths, next);
  return next;
}
