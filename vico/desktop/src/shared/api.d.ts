export type DesktopMode = 'master' | 'slave';

export interface BrowserAccessInfo {
  /** 是否允许局域网访问 */
  enabled: boolean;
  /** 偏好端口（实际端口见 RuntimeInfo.port） */
  preferredPort: number;
  /** 可访问地址：第一个是本机地址，开启局域网后追加网卡地址 */
  urls: string[];
}

export type DaemonStatus = 'idle' | 'starting' | 'online' | 'stopped' | 'failed';

export interface DaemonInfo {
  status: DaemonStatus;
  /** 连的 hub（master 的 exec channel），master 模式下为 null */
  hubUrl: string | null;
  pid: number | null;
  envId: string | null;
  logFile: string;
  lastError: string | null;
}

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
  /** 运行模式：master 起本地服务，slave 连远端 master（本机只跑 daemon） */
  mode: DesktopMode;
  remote: {serverUrl: string; execEnabled: boolean};
  daemon: DaemonInfo;
}

export interface ConnectState {
  mode: DesktopMode;
  serverUrl: string;
  execEnabled: boolean;
  /** 已保存过令牌；出于安全不回传明文 */
  hasToken: boolean;
  sharedRoot: string;
}

export interface ConnectResult {
  ok: boolean;
  detail: string;
}

export interface VicoDesktopApi {
  getRuntime(): Promise<RuntimeInfo>;
  openPath(which: 'userData' | 'logs' | 'shared' | 'daemon-log'): Promise<string>;
  restartServer(): Promise<RuntimeInfo>;
  /** 读取浏览器访问设置与当前可用地址 */
  getBrowserAccess(): Promise<BrowserAccessInfo>;
  /** 开关局域网访问（内部会重启 server 子进程），返回重启后的运行时信息 */
  setBrowserAccess(enabled: boolean): Promise<RuntimeInfo>;
  /** 交给系统默认浏览器打开 */
  openExternal(url: string): Promise<void>;
  /** 「连接 master」配置页：读取当前配置（非本机页面返回 null） */
  getConnectState(): Promise<ConnectState | null>;
  /** 「连接 master」配置页：测试地址通不通 */
  testServer(serverUrl: string): Promise<ConnectResult>;
  /** 「连接 master」配置页：保存并重启应用 */
  saveConnect(input: {
    serverUrl: string;
    deviceToken: string;
    execEnabled: boolean;
  }): Promise<ConnectResult>;
  /** 切换运行模式（会弹确认并重启） */
  setMode(mode: DesktopMode): Promise<{ok: boolean}>;
  platform: NodeJS.Platform;
}

declare global {
  interface Window {
    vicoDesktop?: VicoDesktopApi;
  }
}
