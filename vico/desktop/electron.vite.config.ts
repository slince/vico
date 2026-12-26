import {resolve} from 'node:path';
import {defineConfig, externalizeDepsPlugin} from 'electron-vite';

/*
 * 构建目标：
 * - main / preload：壳本身；
 * - renderer：只有一张「连接 master」表单页（slave 模式首次启动、改地址用）。
 *
 * 主界面不是 renderer：它由 server 子进程托管的 web dist 提供，窗口直接 loadURL 那个 origin，
 * 这样页面里的相对请求、cookie、SSE、WebSocket 全部同源，web 代码零改造。
 */
export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: 'out/main',
      rollupOptions: {
        input: {index: resolve(__dirname, 'src/main/index.ts')},
      },
    },
  },
  renderer: {
    // 生产态用 file:// 加载，资源必须走相对路径
    base: './',
    build: {
      outDir: 'out/renderer',
      rollupOptions: {
        input: {index: resolve(__dirname, 'src/renderer/index.html')},
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: 'out/preload',
      rollupOptions: {
        input: {index: resolve(__dirname, 'src/preload/index.ts')},
        output: {
          // sandbox 下的 preload 必须是 CJS
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
});
