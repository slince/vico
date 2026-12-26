import {contextBridge, ipcRenderer} from 'electron';
import type {DesktopMode, VicoDesktopApi} from '../shared/api';

/**
 * 渲染层只拿到「运行时信息 + 几个壳操作」，不代理任何业务数据：
 * 页面所有请求都是同源相对路径直连 server 子进程，走浏览器原生 fetch / SSE / WS。
 *
 * 连接配置（`getConnectState` / `saveConnect` 等）只对桌面端自己的连接页有用，
 * 主进程会校验调用来源，远端 master 的页面调不动。
 */
const api: VicoDesktopApi = {
  getRuntime: () => ipcRenderer.invoke('vico:runtime'),
  openPath: (which) => ipcRenderer.invoke('vico:open-path', which),
  restartServer: () => ipcRenderer.invoke('vico:restart-server'),
  getBrowserAccess: () => ipcRenderer.invoke('vico:browser-access:get'),
  setBrowserAccess: (enabled) => ipcRenderer.invoke('vico:browser-access:set', enabled),
  openExternal: (url) => ipcRenderer.invoke('vico:open-external', url),
  getConnectState: () => ipcRenderer.invoke('vico:connect:state'),
  testServer: (serverUrl) => ipcRenderer.invoke('vico:connect:test', {serverUrl}),
  saveConnect: (input) => ipcRenderer.invoke('vico:connect:save', input),
  setMode: (mode: DesktopMode) => ipcRenderer.invoke('vico:mode:set', mode),
  platform: process.platform,
};

contextBridge.exposeInMainWorld('vicoDesktop', api);
