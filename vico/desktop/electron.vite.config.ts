import {resolve} from 'node:path';
import {defineConfig, externalizeDepsPlugin} from 'electron-vite';

/*
 * 桌面端只有 main / preload 两个构建目标：
 * 渲染层不是独立前端，而是 server 子进程托管的 web dist，窗口直接 loadURL 那一个 origin。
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
