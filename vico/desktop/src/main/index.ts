import {app, BrowserWindow, dialog, ipcMain, Menu, shell, type WebContents} from 'electron';
import {join} from 'node:path';
import {resolvePaths} from './paths';
import {ServerSupervisor} from './supervisor';
import {buildMenu} from './menu';
import {updateBrowserAccess} from './settings';

const smoke = process.argv.includes('--smoke');

// 必须在任何 app.getPath('userData') 之前定名，否则目录会变成 "@vico/desktop"
app.setName('Vico');

const paths = resolvePaths();
const supervisor = new ServerSupervisor(paths);

let mainWindow: BrowserWindow | null = null;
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

function createWindow(origin: string): BrowserWindow {
  const win = new BrowserWindow({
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
  });

  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  hardenContents(win.webContents);
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    if (code === -3) return; // 用户主动中断（刷新/跳转）
    void dialog.showMessageBox({
      type: 'error',
      message: '页面加载失败',
      detail: `${url}\n${code} ${desc}\n\n可尝试「重启本地服务」。`,
    });
  });

  void win.loadURL(origin);
  return win;
}

async function boot(): Promise<void> {
  appOrigin = await supervisor.start();
  if (smoke) {
    console.log(`[smoke] server ready at ${appOrigin}`);
    console.log(`[smoke] userData=${paths.userData} log=${paths.logFile}`);
    app.quit();
    return;
  }
  mainWindow = createWindow(appOrigin);
  Menu.setApplicationMenu(buildMenu({supervisor, paths, getWindow: () => mainWindow}));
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

ipcMain.handle('vico:runtime', () => supervisor.info(app.getVersion()));

ipcMain.handle('vico:open-path', async (_e, which: 'userData' | 'logs' | 'shared') => {
  const target =
    which === 'logs' ? paths.logsDir : which === 'shared' ? paths.sharedRoot : paths.userData;
  return shell.openPath(target);
});

ipcMain.handle('vico:browser-access:get', () => supervisor.browserAccessInfo());

ipcMain.handle('vico:browser-access:set', async (_e, enabled: boolean) => {
  updateBrowserAccess(paths, {enabled: Boolean(enabled)});
  // 监听地址是启动参数，改完必须重启子进程；restart() 里会重新 loadURL
  await restart();
  return supervisor.info(app.getVersion());
});

ipcMain.handle('vico:open-external', async (_e, url: string) => {
  // 只放行 http(s)，避免渲染层借这个口子调起任意协议
  if (/^https?:\/\//i.test(url)) await shell.openExternal(url);
});

ipcMain.handle('vico:restart-server', async () => {
  await restart();
  return supervisor.info(app.getVersion());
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
  });
}
