import {contextBridge, ipcRenderer} from 'electron';
import type {VicoDesktopApi} from '../shared/api';

/**
 * 渲染层只拿到「运行时信息 + 几个壳操作」，不代理任何业务数据：
 * 页面所有请求都是同源相对路径直连 server 子进程，走浏览器原生 fetch / SSE / WS。
 */
const api: VicoDesktopApi = {
  getRuntime: () => ipcRenderer.invoke('vico:runtime'),
  openPath: (which) => ipcRenderer.invoke('vico:open-path', which),
  restartServer: () => ipcRenderer.invoke('vico:restart-server'),
  getBrowserAccess: () => ipcRenderer.invoke('vico:browser-access:get'),
  setBrowserAccess: (enabled) => ipcRenderer.invoke('vico:browser-access:set', enabled),
  openExternal: (url) => ipcRenderer.invoke('vico:open-external', url),
  platform: process.platform,
};

contextBridge.exposeInMainWorld('vicoDesktop', api);
