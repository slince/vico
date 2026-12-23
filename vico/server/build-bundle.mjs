/**
 * 打包 server 为可独立运行的 ESM 单文件（桌面端使用）。
 *
 * 只打包仓库内的 `@vico/*` 源码，第三方依赖一律 external —— 原因有三个：
 * 1. workspace 包 exports 指向 `src/index.ts`（TS 源码），Node 无法直接运行，
 *    必须由打包器接管；这正是 `tsc` 产出的 dist 无法独立启动的根因。
 * 2. 原生模块（node-pty / libsql / ripgrep / esbuild）一旦内联，平台二进制路径
 *    与 `require` 语义都会失效，external 才能保持它们在 node_modules 里的原始布局。
 * 3. 动态 import 的可选依赖（@huggingface/transformers）被内联后会变成加载期硬依赖，
 *    把 `rag.embedder: none` 的默认配置直接变成启动失败。
 *
 * 产物依赖运行目录旁的 node_modules（`pnpm deploy` 裁剪后的生产依赖）。
 */
import {build} from 'esbuild';
import {copyFileSync, existsSync, mkdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const entry = join(here, 'src/index.ts');
const outfile = join(here, 'bundle/server.mjs');

/** `@vico/xxx` → `<repo>/packages/xxx/src/index.ts` */
const workspacePlugin = {
  name: 'vico-workspace-source',
  setup(b) {
    b.onResolve({filter: /^@vico\//}, (args) => {
      const pkg = args.path.split('/')[1];
      const source = join(repoRoot, 'packages', pkg, 'src/index.ts');
      if (!existsSync(source)) {
        return {errors: [{text: `workspace 包缺少入口：${source}`}]};
      }
      return {path: source};
    });
  },
};

/*
 * CJS 兼容 shim：被 external 之外的少量 CJS 代码在 ESM 形态下会用到 `require`。
 * 注意不要在这里声明 `__dirname` / `__filename` —— 仓库内有源码自己声明了同名常量，
 * 顶层再声明会直接 SyntaxError（Identifier has already been declared）。
 */
const banner = `import { createRequire as __vicoCreateRequire } from 'node:module';
const require = __vicoCreateRequire(import.meta.url);`;

await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  plugins: [workspacePlugin],
  banner: {js: banner},
  logLevel: 'warning',
  metafile: false,
});

console.log(`[bundle] server → ${outfile}`);

/*
 * `packages/boot/src/bootstrap.ts` 用 `new URL('./config/default.config.yaml', import.meta.url)`
 * 定位默认配置，打包后该路径相对产物文件解析，因此必须把 yaml 资产一并拷到 bundle/config 下。
 */
const assets = [['packages/boot/src/config/default.config.yaml', 'bundle/config/default.config.yaml']];
for (const [from, to] of assets) {
  const src = join(repoRoot, from);
  const dest = join(here, to);
  mkdirSync(dirname(dest), {recursive: true});
  copyFileSync(src, dest);
  console.log(`[bundle] asset ${from} → ${to}`);
}
