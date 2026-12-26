/**
 * 把 `@vico/daemon` 打成可独立运行的 ESM 单文件，供打包后的桌面端当子进程启动。
 *
 * 与 server 的 bundle 同一套理由：workspace 包的 exports 指向 `src/index.ts`（TS 源码），
 * Node 跑不了，必须由打包器接管；第三方依赖（目前只有 ws）保持 external，
 * 由 runtime 目录旁的 node_modules 解析 —— 所以 daemon 子进程的 cwd 必须是 runtime。
 */
import {build} from 'esbuild';
import {existsSync, mkdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, '..');
const repoRoot = resolve(desktopRoot, '../..');
const entry = join(repoRoot, 'packages/daemon/src/cli.ts');
const outfile = join(desktopRoot, 'runtime/vico-daemon.mjs');

/** `@vico/xxx[/sub]` → `<repo>/packages/xxx/src/<sub>.ts`（sub 缺省 index） */
const workspacePlugin = {
  name: 'vico-workspace-source',
  setup(b) {
    b.onResolve({filter: /^@vico\//}, (args) => {
      const [, pkg, sub] = args.path.split('/');
      const source = join(repoRoot, 'packages', pkg, 'src', `${sub ?? 'index'}.ts`);
      if (!existsSync(source)) return {errors: [{text: `workspace 包缺少入口：${source}`}]};
      return {path: source};
    });
  },
};

mkdirSync(dirname(outfile), {recursive: true});

await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  plugins: [workspacePlugin],
  // 顶层 await 与 `import.meta.url` 都靠原生 ESM，不需要 createRequire 垫片（ws 由 external 走 CJS 互操作）
  logLevel: 'warning',
});

console.log(`[daemon] 打包完成：${outfile}`);
