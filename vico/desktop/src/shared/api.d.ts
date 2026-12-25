export interface RuntimeInfo {
  status: 'idle' | 'starting' | 'running' | 'stopped' | 'failed';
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

export interface BrowserAccessInfo {
  /** 是否允许局域网访问 */
  enabled: boolean;
  /** 偏好端口（实际端口见 RuntimeInfo.port） */
  preferredPort: number;
  /** 可访问地址：第一个是本机地址，开启局域网后追加网卡地址 */
  urls: string[];
}

export interface VicoDesktopApi {
  getRuntime(): Promise<RuntimeInfo>;
  openPath(which: 'userData' | 'logs' | 'shared'): Promise<string>;
  restartServer(): Promise<RuntimeInfo>;
  /** 读取浏览器访问设置与当前可用地址 */
  getBrowserAccess(): Promise<BrowserAccessInfo>;
  /** 开关局域网访问（内部会重启 server 子进程），返回重启后的运行时信息 */
  setBrowserAccess(enabled: boolean): Promise<RuntimeInfo>;
  /** 交给系统默认浏览器打开 */
  openExternal(url: string): Promise<void>;
  platform: NodeJS.Platform;
}

declare global {
  interface Window {
    vicoDesktop?: VicoDesktopApi;
  }
}
