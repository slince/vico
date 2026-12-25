import {app, BrowserWindow, Menu, shell, type MenuItemConstructorOptions} from 'electron';
import type {VicoPaths} from './paths';
import type {ServerSupervisor} from './supervisor';

interface MenuDeps {
  supervisor: ServerSupervisor;
  paths: VicoPaths;
  getWindow: () => BrowserWindow | null;
}

export function buildMenu({supervisor, paths, getWindow}: MenuDeps): Menu {
  const isMac = process.platform === 'darwin';

  const restartItem: MenuItemConstructorOptions = {
    label: '重启本地服务',
    accelerator: 'CmdOrCtrl+Shift+R',
    click: async () => {
      const origin = await supervisor.restart();
      await getWindow()?.loadURL(origin);
    },
  };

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
      submenu: [
        restartItem,
        {type: 'separator'},
        {label: '打开配置与数据目录（~/vico）', click: () => void shell.openPath(paths.sharedRoot)},
        {label: '在浏览器中打开（本机）', click: () => {
          const url = supervisor.origin;
          if (url) void shell.openExternal(url);
        }},
        {label: '打开日志', click: () => void shell.openPath(paths.logsDir)},
      ],
    },
    {role: 'windowMenu'},
  ];

  return Menu.buildFromTemplate(template);
}
