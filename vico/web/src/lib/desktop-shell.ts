/**
 * 桌面壳（Electron）环境探测。
 *
 * preload 在页面脚本之前把 `window.vicoDesktop` 桥接进渲染层，因此模块初始化时就能读到。
 * 纯浏览器访问下没有这个对象，所有适配逻辑自动失效。
 */

interface DesktopBridge {
  platform?: string;
}

const bridge = (window as unknown as { vicoDesktop?: DesktopBridge }).vicoDesktop;

/** 是否跑在 Electron 桌面壳里 */
export const isDesktopShell = Boolean(bridge);

/** 当前桌面平台的 process.platform 值（浏览器下为空串） */
export const desktopPlatform = bridge?.platform ?? '';

/**
 * macOS 桌面包：标题栏用的是 `hiddenInset`，红黄绿交通灯浮在窗口左上角的内容之上。
 * 需要页面自己让出这块位置，否则会压住侧边栏顶部的 logo。
 */
export const isMacDesktop = isDesktopShell && desktopPlatform === 'darwin';

if (typeof document !== 'undefined') {
  if (isDesktopShell) document.documentElement.dataset.shell = 'desktop';
  if (desktopPlatform) document.documentElement.dataset.platform = desktopPlatform;
}
