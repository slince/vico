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
}

export interface VicoDesktopApi {
  getRuntime(): Promise<RuntimeInfo>;
  openPath(which: 'userData' | 'logs' | 'shared'): Promise<string>;
  restartServer(): Promise<RuntimeInfo>;
  platform: NodeJS.Platform;
}

declare global {
  interface Window {
    vicoDesktop?: VicoDesktopApi;
  }
}
