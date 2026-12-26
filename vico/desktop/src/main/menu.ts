import {app, BrowserWindow, Menu, shell, type MenuItemConstructorOptions} from 'electron';
import type {VicoPaths} from './paths';
import type {ServerSupervisor} from './supervisor';
import type {DaemonSupervisor} from './daemon';
import type {DesktopMode} from './settings';

interface MenuDeps {
  mode: DesktopMode;
  supervisor: ServerSupervisor;
  daemon: DaemonSupervisor;
  paths: VicoPaths;
  getWindow: () => BrowserWindow | null;
  /** slave：打开「连接 master」配置窗口 */
  openConnect: () => void;
  /** 切换运行模式（内部会重启应用） */
  setMode: (mode: DesktopMode) => void;
}

export function buildMenu({
  mode,
  supervisor,
  daemon,
  paths,
  getWindow,
  openConnect,
  setMode,
}: MenuDeps): Menu {
  const isMac = process.platform === 'darwin';

  const restartItem: MenuItemConstructorOptions =
    mode === 'master'
      ? {
          label: '重启本地服务',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: async () => {
            const origin = await supervisor.restart();
            await getWindow()?.loadURL(origin);
          },
        }
      : {
          label: '重新加载页面',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => void getWindow()?.webContents.reload(),
        };

  const serviceItems: MenuItemConstructorOptions[] =
    mode === 'master'
      ? [
          restartItem,
          {type: 'separator'},
          {label: '打开配置与数据目录（~/vico）', click: () => void shell.openPath(paths.sharedRoot)},
          {
            label: '在浏览器中打开（本机）',
            click: () => {
              const url = supervisor.origin;
              if (url) void shell.openExternal(url);
            },
          },
          {label: '打开日志', click: () => void shell.openPath(paths.logsDir)},
          {type: 'separator'},
          {label: '切换到从机模式（Slave）…', click: () => setMode('slave')},
        ]
      : [
          restartItem,
          {type: 'separator'},
          {label: '配置 master 地址与设备令牌…', click: () => openConnect()},
          {
            label:
              daemon.info().status === 'online'
                ? `本机执行环境：已启动（${daemon.info().envId ?? '-'}）`
                : '本机执行环境：未启动',
            enabled: false,
          },
          {label: '打开 daemon 日志', click: () => void shell.openPath(paths.daemonLogFile)},
          {label: '打开配置目录（~/vico）', click: () => void shell.openPath(paths.sharedRoot)},
          {type: 'separator'},
          {label: '切回主机模式（Master）…', click: () => setMode('master')},
        ];

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.getName(),
            submenu: [
              {role: 'about' as const},
              {type: 'separator' as const},
              {role: 'hide' as const},
              {role: 'hideOthers' as const},
              {role: 'unhide' as const},
              {type: 'separator' as const},
              {role: 'quit' as const},
            ],
          },
        ]
      : []),
    {
      label: '编辑',
      submenu: [
        {role: 'undo'},
        {role: 'redo'},
        {type: 'separator'},
        {role: 'cut'},
        {role: 'copy'},
        {role: 'paste'},
        {role: 'selectAll'},
      ],
    },
    {
      label: '视图',
      submenu: [
        {role: 'reload'},
        {role: 'forceReload'},
        {role: 'toggleDevTools'},
        {type: 'separator'},
        {role: 'resetZoom'},
        {role: 'zoomIn'},
        {role: 'zoomOut'},
        {type: 'separator'},
        {role: 'togglefullscreen'},
      ],
    },
    {
      label: '服务',
      submenu: serviceItems,
    },
    {role: 'windowMenu'},
  ];

  return Menu.buildFromTemplate(template);
}
