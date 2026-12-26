import {app, BrowserWindow, dialog, ipcMain, Menu, shell, type WebContents} from 'electron';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {resolvePaths} from './paths';
import {ServerSupervisor} from './supervisor';
import {DaemonSupervisor} from './daemon';
import {buildMenu} from './menu';
import {
  normalizeServerUrl,
  readSettings,
  updateSettings,
  type DesktopMode,
  type DesktopSettings,
} from './settings';

const smoke = process.argv.includes('--smoke');

// 必须在任何 app.getPath('userData') 之前定名，否则目录会变成 "@vico/desktop"
app.setName('Vico');

const paths = resolvePaths();
const supervisor = new ServerSupervisor(paths);
const daemon = new DaemonSupervisor(paths);

let mainWindow: BrowserWindow | null = null;
let connectWindow: BrowserWindow | null = null;
let settings: DesktopSettings = readSettings(paths);
let appOrigin: string | null = null;

function isSameOrigin(url: string): boolean {
  if (!appOrigin) return false;
  try {
    return new URL(url).origin === new URL(appOrigin).origin;
  } catch {
    return false;
  }
}

function hardenContents(contents: WebContents): void {
  // 站内跳转放行（react-router 自己处理），站外一律交给系统浏览器
  contents.setWindowOpenHandler(({url}) => {
    if (/^https?:/i.test(url) && !isSameOrigin(url)) void shell.openExternal(url);
    return {action: 'deny'};
  });
  contents.on('will-navigate', (event, url) => {
    if (!isSameOrigin(url)) {
      event.preventDefault();
      if (/^https?:/i.test(url)) void shell.openExternal(url);
    }
  });
}

function baseWindowOptions(): Electron.BrowserWindowConstructorOptions {
  return {
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#0b0b12',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: {x: 16, y: 16},
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  };
}

function createWindow(origin: string): BrowserWindow {
  const win = new BrowserWindow(baseWindowOptions());

  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  hardenContents(win.webContents);
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    if (code === -3) return; // 用户主动中断（刷新/跳转）
    if (settings.mode === 'slave') {
      void promptRemoteFailure(url, `${code} ${desc}`);
      return;
    }
    void dialog.showMessageBox({
      type: 'error',
      message: '页面加载失败',
      detail: `${url}\n${code} ${desc}\n\n可尝试「重启本地服务」。`,
    });
  });

  void win.loadURL(origin);
  return win;
}

/** slave：连不上 master 时给出「重试 / 改地址 / 退出」三条路，不做静默降级 */
async function promptRemoteFailure(url: string, detail: string): Promise<void> {
  const {response} = await dialog.showMessageBox({
    type: 'error',
    message: '连接不上 master',
    detail: `${url}\n${detail}\n\n请确认 master 端已开启「局域网访问」，以及地址与端口是否正确。`,
    buttons: ['重试', '修改地址与令牌', '退出'],
    defaultId: 0,
    cancelId: 2,
  });
  if (response === 0) void mainWindow?.loadURL(url);
  else if (response === 1) openConnectWindow();
  else app.quit();
}

/** 「连接 master」配置窗口：slave 首次启动与之后改地址都用它 */
function openConnectWindow(): void {
  if (connectWindow && !connectWindow.isDestroyed()) {
    connectWindow.show();
    connectWindow.focus();
    return;
  }
  const win = new BrowserWindow({
    ...baseWindowOptions(),
    width: 720,
    height: 620,
    minWidth: 640,
    minHeight: 560,
    title: 'Vico · 连接 master',
  });
  connectWindow = win;
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (connectWindow === win) connectWindow = null;
  });
  hardenContents(win.webContents);

  // 开发态由 electron-vite 提供 renderer dev server，打包后读 out/renderer
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  const file = join(__dirname, '../renderer/index.html');
  if (devUrl) void win.loadURL(devUrl);
  else if (existsSync(file)) void win.loadFile(file);
  else void dialog.showErrorBox('缺少连接页面', `找不到 ${file}，请重新构建桌面端。`);
}

/** 渲染层发来的 IPC 只认「自己打包进去的页面」，远端 master 的页面不能改本机配置 */
function fromOwnPage(event: Electron.IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? '';
  if (url.startsWith('file://')) return true;
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  return Boolean(devUrl && url.startsWith(devUrl));
}

function relaunch(): void {
  app.relaunch();
  app.exit(0);
}

function reloadMenu(): void {
  Menu.setApplicationMenu(
    buildMenu({
      mode: settings.mode,
      supervisor,
      daemon,
      paths,
      getWindow: () => mainWindow,
      openConnect: () => openConnectWindow(),
      setMode: (mode) => switchMode(mode),
    }),
  );
}

function switchMode(mode: DesktopMode): void {
  if (mode === settings.mode) return;
  const message =
    mode === 'slave'
      ? '切换为从机模式后：本机不再运行服务端，界面来自远端 master，本机只提供命令与文件执行能力。\n\n应用需要重启，是否继续？'
      : '切回主机模式后：本机重新运行服务端，数据与配置沿用本机 ~/vico。\n\n应用需要重启，是否继续？';
  void dialog
    .showMessageBox({
      type: 'question',
      message: mode === 'slave' ? '切换到从机模式？' : '切回主机模式？',
      detail: message,
      buttons: ['切换并重启', '取消'],
      defaultId: 0,
      cancelId: 1,
    })
    .then(({response}) => {
      if (response !== 0) return;
      updateSettings(paths, {mode});
      relaunch();
    });
}

async function boot(): Promise<void> {
  settings = readSettings(paths);

  if (settings.mode === 'slave') {
    const serverUrl = normalizeServerUrl(settings.remote.serverUrl);
    if (!serverUrl) {
      // 首次进从机模式：没有地址就没有界面，先让用户填
      openConnectWindow();
      reloadMenu();
      return;
    }
    appOrigin = serverUrl;
    if (settings.remote.execEnabled && settings.remote.deviceToken) {
      daemon.start(serverUrl, settings.remote.deviceToken);
    }
    if (smoke) {
      console.log(`[smoke] slave mode, master=${serverUrl} daemon=${daemon.info().status}`);
      app.quit();
      return;
    }
    mainWindow = createWindow(serverUrl);
    reloadMenu();
    return;
  }

  appOrigin = await supervisor.start();
  if (smoke) {
    console.log(`[smoke] server ready at ${appOrigin}`);
    console.log(`[smoke] userData=${paths.userData} log=${paths.logFile}`);
    app.quit();
    return;
  }
  mainWindow = createWindow(appOrigin);
  reloadMenu();
}

async function restart(): Promise<void> {
  try {
    appOrigin = await supervisor.restart();
    await mainWindow?.loadURL(appOrigin);
  } catch (err) {
    await dialog.showMessageBox({
      type: 'error',
      message: '重启本地服务失败',
      detail: `${(err as Error).message}\n\n日志：${paths.logFile}`,
    });
  }
}

function runtimeInfo() {
  return {
    ...supervisor.info(app.getVersion()),
    mode: settings.mode,
    remote: {serverUrl: settings.remote.serverUrl, execEnabled: settings.remote.execEnabled},
    daemon: daemon.info(),
  };
}

ipcMain.handle('vico:runtime', () => runtimeInfo());

ipcMain.handle('vico:open-path', async (_e, which: 'userData' | 'logs' | 'shared' | 'daemon-log') => {
  const target =
    which === 'logs'
      ? paths.logsDir
      : which === 'shared'
        ? paths.sharedRoot
        : which === 'daemon-log'
          ? paths.daemonLogFile
          : paths.userData;
  return shell.openPath(target);
});

ipcMain.handle('vico:browser-access:get', () => supervisor.browserAccessInfo());

ipcMain.handle('vico:browser-access:set', async (_e, enabled: boolean) => {
  // slave 模式下本机没有 server，改监听地址只会把 server 意外拉起来
  if (settings.mode !== 'master') return runtimeInfo();
  updateSettings(paths, {browserAccess: {enabled: Boolean(enabled)}});
  // 监听地址是启动参数，改完必须重启子进程；restart() 里会重新 loadURL
  await restart();
  return runtimeInfo();
});

ipcMain.handle('vico:open-external', async (_e, url: string) => {
  // 只放行 http(s)，避免渲染层借这个口子调起任意协议
  if (/^https?:\/\//i.test(url)) await shell.openExternal(url);
});

ipcMain.handle('vico:restart-server', async () => {
  await restart();
  return runtimeInfo();
});

// —— 「连接 master」配置页专用（只对自己打包的页面开放） ——

ipcMain.handle('vico:connect:state', (event) => {
  if (!fromOwnPage(event)) return null;
  return {
    mode: settings.mode,
    serverUrl: settings.remote.serverUrl,
    execEnabled: settings.remote.execEnabled,
    hasToken: Boolean(settings.remote.deviceToken),
    sharedRoot: paths.sharedRoot,
  };
});

ipcMain.handle('vico:connect:test', async (event, input: {serverUrl: string}) => {
  if (!fromOwnPage(event)) return {ok: false, detail: '非法调用来源'};
  const serverUrl = normalizeServerUrl(input?.serverUrl ?? '');
  if (!serverUrl) return {ok: false, detail: '地址格式不对，示例：http://192.168.1.20:3001'};
  try {
    const res = await fetch(`${serverUrl}/health`, {signal: AbortSignal.timeout(4000)});
    if (!res.ok) return {ok: false, detail: `master 返回 ${res.status}`};
    return {ok: true, detail: `已连通 ${serverUrl}`};
  } catch (err) {
    return {ok: false, detail: `连不上：${(err as Error).message}`};
  }
});

ipcMain.handle(
  'vico:connect:save',
  (event, input: {serverUrl: string; deviceToken: string; execEnabled: boolean}) => {
    if (!fromOwnPage(event)) return {ok: false, detail: '非法调用来源'};
    const serverUrl = normalizeServerUrl(input?.serverUrl ?? '');
    if (!serverUrl) return {ok: false, detail: '地址格式不对，示例：http://192.168.1.20:3001'};
    // 令牌留空 = 沿用已保存的那个（连接页不回传明文，只显示「已保存」）
    const typedToken = (input.deviceToken ?? '').trim();
    updateSettings(paths, {
      mode: 'slave',
      remote: {
        serverUrl,
        deviceToken: typedToken || readSettings(paths).remote.deviceToken,
        execEnabled: Boolean(input.execEnabled),
      },
    });
    // 运行模式与负载地址都是启动期决定的，保存后统一重启，避免半生效
    setTimeout(relaunch, 120);
    return {ok: true, detail: '已保存，正在重启应用…'};
  },
);

ipcMain.handle('vico:mode:set', (event, mode: DesktopMode) => {
  if (!fromOwnPage(event)) return {ok: false};
  switchMode(mode === 'slave' ? 'slave' : 'master');
  return {ok: true};
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    // 开发态跑的是 electron 本体，Dock 图标默认是 Electron 的，手动换成应用图标
    // （打包后由 build/icon.icns 决定，不需要这段）
    if (process.platform === 'darwin' && !app.isPackaged) {
      app.dock?.setIcon(join(__dirname, '../../build/icon.png'));
    }

    // 语音输入需要麦克风；其余权限一律拒绝
    const {session} = await import('electron');
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'media');
    });

    supervisor.onUnexpectedExit = (code, signal) => {
      if (smoke) {
        console.error(`[smoke] server exited code=${code} signal=${signal}`);
        app.exit(1);
        return;
      }
      void dialog
        .showMessageBox({
          type: 'error',
          message: '本地服务已停止',
          detail: `退出码 ${code ?? '-'}，信号 ${signal ?? '-'}。\n日志：${paths.logFile}`,
          buttons: ['重启服务', '打开日志目录', '退出'],
          defaultId: 0,
          cancelId: 2,
        })
        .then(({response}) => {
          if (response === 0) void restart();
          else if (response === 1) void shell.openPath(paths.logsDir);
          else app.quit();
        });
    };

    // daemon 连不上不打断使用：界面还能用，只是本机不能当执行环境，提示一次
    daemon.onFailing = (message) => {
      if (smoke) {
        console.error(`[smoke] ${message}`);
        return;
      }
      void dialog.showMessageBox({
        type: 'warning',
        message: '本机执行环境未上线',
        detail: `${message}\n\n日志：${paths.daemonLogFile}`,
        buttons: ['打开日志', '知道了'],
        defaultId: 1,
        cancelId: 1,
      });
    };

    try {
      await boot();
    } catch (err) {
      console.error(err);
      if (smoke) {
        app.exit(1);
        return;
      }
      dialog.showErrorBox('Vico 启动失败', `${(err as Error).message}\n\n日志：${paths.logFile}`);
      app.quit();
    }
  });

  app.on('activate', () => {
    if (mainWindow || !appOrigin || smoke) return;
    mainWindow = createWindow(appOrigin);
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    void supervisor.stop();
    void daemon.stop();
  });
}
