import {chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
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

/** 本机是被谁当执行环境：远端 master 地址 + 设备令牌。 */
export interface RemoteSettings {
  /** master 的服务地址，如 `http://192.168.1.20:3001` */
  serverUrl: string;
  /** master 上为该设备生成的一次性明文（只在这里保存，见文件权限说明） */
  deviceToken: string;
  /** 是否把本机作为执行环境（关掉就不起 daemon，只当浏览器用） */
  execEnabled: boolean;
}

/**
 * 一台桌面只能是 master 或 slave：
 * - `master`：本机起 server，会话/模型/agent 全在本机；
 * - `slave`：不起本机 server，界面来自远端 master，本机只跑 daemon 提供命令与文件能力。
 */
export type DesktopMode = 'master' | 'slave';

export interface DesktopSettings {
  mode: DesktopMode;
  browserAccess: BrowserAccessSettings;
  remote: RemoteSettings;
}

const DEFAULT_PORT = 3001;

const DEFAULTS: DesktopSettings = {
  mode: 'master',
  browserAccess: {enabled: false, port: DEFAULT_PORT},
  remote: {serverUrl: '', deviceToken: '', execEnabled: true},
};

export function settingsFile(paths: VicoPaths): string {
  return join(paths.sharedRoot, 'desktop.json');
}

function normalizePort(value: unknown): number {
  const port = Number(value);
  // 非法端口（0/NaN/超范围）一律回落默认值，避免把 server 起在奇怪的地方
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PORT;
}

function normalizeRemote(raw: Partial<RemoteSettings> | undefined): RemoteSettings {
  return {
    serverUrl: typeof raw?.serverUrl === 'string' ? raw.serverUrl.trim() : '',
    deviceToken: typeof raw?.deviceToken === 'string' ? raw.deviceToken.trim() : '',
    // 缺省开启：填了 master 地址和令牌就是「想被用」，不额外多点一次
    execEnabled: raw?.execEnabled === undefined ? true : Boolean(raw.execEnabled),
  };
}

export function readSettings(paths: VicoPaths): DesktopSettings {
  const file = settingsFile(paths);
  if (!existsSync(file)) return DEFAULTS;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<DesktopSettings>;
    return {
      // 老配置没有 mode 字段：那时只有 master 这一种形态
      mode: raw.mode === 'slave' ? 'slave' : 'master',
      browserAccess: {
        enabled: Boolean(raw.browserAccess?.enabled),
        port: normalizePort(raw.browserAccess?.port),
      },
      remote: normalizeRemote(raw.remote),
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
  // 含设备令牌明文：只给自己的用户读写，别让同机其他账号看到
  chmodSync(file, 0o600);
}

export function updateSettings(
  paths: VicoPaths,
  patch: Partial<Pick<DesktopSettings, 'mode'>> & {
    browserAccess?: Partial<BrowserAccessSettings>;
    remote?: Partial<RemoteSettings>;
  },
): DesktopSettings {
  const current = readSettings(paths);
  const next: DesktopSettings = {
    mode: patch.mode ?? current.mode,
    browserAccess: {...current.browserAccess, ...patch.browserAccess},
    remote: {...current.remote, ...patch.remote},
  };
  writeSettings(paths, next);
  return next;
}

export function updateBrowserAccess(
  paths: VicoPaths,
  patch: Partial<BrowserAccessSettings>,
): DesktopSettings {
  return updateSettings(paths, {browserAccess: patch});
}

/** `http://host:3001/` → `http://host:3001`；非法地址返回 `null`。 */
export function normalizeServerUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** `http://host:3001` → `ws://host:3001/api/v1/exec/channel`（daemon 的 hub 地址）。 */
export function toHubUrl(serverUrl: string): string {
  const url = new URL(serverUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/api/v1/exec/channel';
  url.search = '';
  url.hash = '';
  return url.toString();
}
