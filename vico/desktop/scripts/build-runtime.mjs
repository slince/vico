/**
 * 组装桌面端运行时目录 `vico/desktop/runtime`，供 electron-builder 作为 extraResources 打包。
 *
 * 为什么需要这么一层：
 * - 仓库里所有 `packages/*` 的 exports 都指向 `src/index.ts`，`tsc` 产出的 dist 无法被 Node 直接执行，
 *   所以 server 必须先用 esbuild 打成一个 bundle（见 vico/server/build-bundle.mjs）。
 * - bundle 里的第三方依赖全部 external，而 pnpm 的隔离布局下 bundle 旁边没有扁平 node_modules，
 *   所以这里用「依赖并集 + hoisted 安装」重建一份可移植的生产依赖树。
 */
import {execFileSync} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, '..');
const repoRoot = resolve(desktopRoot, '../..');
const runtimeDir = join(desktopRoot, 'runtime');

const skipWeb = process.argv.includes('--skip-web');

function run(cmd, args, cwd) {
  console.log(`\n$ ${cmd} ${args.join(' ')}  (${cwd})`);
  execFileSync(cmd, args, {cwd, stdio: 'inherit'});
}

/** 解析 pnpm-workspace.yaml 的 catalog（只取 `name: version` 这类标量行，够用且不引依赖） */
function readCatalog() {
  const text = readFileSync(join(repoRoot, 'pnpm-workspace.yaml'), 'utf8');
  const lines = text.split('\n');
  const catalog = {};
  let inCatalog = false;
  for (const line of lines) {
    if (/^catalog:\s*$/.test(line)) {
      inCatalog = true;
      continue;
    }
    if (inCatalog) {
      if (/^\S/.test(line) && line.trim() !== '') break; // 离开 catalog 段
      const m = line.match(/^\s{2,}(['"]?)([^'":]+)\1:\s*(.+?)\s*$/);
      if (!m) continue;
      catalog[m[2]] = m[3].replace(/^['"]|['"]$/g, '');
    }
  }
  return catalog;
}

/** 汇总所有 workspace 包（含 server）的第三方运行时依赖，取版本并集 */
function collectDeps() {
  const catalog = readCatalog();
  const deps = {};
  const conflicts = [];
  const scan = (file) => {
    if (!existsSync(file)) return;
    const pkg = JSON.parse(readFileSync(file, 'utf8'));
    for (const [name, raw] of Object.entries(pkg.dependencies ?? {})) {
      if (name.startsWith('@vico/')) continue;
      let version = raw;
      if (version === 'catalog:') version = catalog[name];
      if (!version || version.startsWith('workspace:')) continue;
      if (deps[name] && deps[name] !== version) {
        conflicts.push(`${name}: ${deps[name]} vs ${version}`);
        continue;
      }
      deps[name] = version;
    }
  };
  for (const dir of readdirSync(join(repoRoot, 'packages'))) scan(join(repoRoot, 'packages', dir, 'package.json'));
  scan(join(repoRoot, 'vico/server/package.json'));
  if (conflicts.length) console.warn('[runtime] 版本冲突（保留先出现的版本）：\n  ' + conflicts.join('\n  '));
  return deps;
}

// 1) 前端产物
if (!skipWeb) run('pnpm', ['--filter', '@vico/web', 'build'], repoRoot);
else if (!existsSync(join(repoRoot, 'vico/web/dist/index.html'))) {
  throw new Error('缺少 vico/web/dist，去掉 --skip-web 重跑');
}

// 2) server bundle
run('node', ['build-bundle.mjs'], join(repoRoot, 'vico/server'));

// 3) 重建 runtime 骨架
rmSync(runtimeDir, {recursive: true, force: true});
mkdirSync(runtimeDir, {recursive: true});
cpSync(join(repoRoot, 'vico/server/bundle/server.mjs'), join(runtimeDir, 'server.mjs'));
cpSync(join(repoRoot, 'vico/server/bundle/config'), join(runtimeDir, 'config'), {recursive: true});
cpSync(join(repoRoot, 'vico/server/drizzle'), join(runtimeDir, 'drizzle'), {recursive: true});
cpSync(join(repoRoot, 'vico/web/dist'), join(runtimeDir, 'web'), {recursive: true});

// 4) 生产依赖（hoisted 扁平布局，保证 bundle 的 bare import 能解析）
const deps = collectDeps();
writeFileSync(
  join(runtimeDir, 'package.json'),
  JSON.stringify(
    {
      name: 'vico-runtime',
      private: true,
      type: 'module',
      dependencies: Object.fromEntries(Object.entries(deps).sort()),
    },
    null,
    2,
  ) + '\n',
);

run(
  'pnpm',
  [
    'install',
    '--prod',
    '--ignore-workspace',
    '--config.node-linker=hoisted',
    // 原生包的 build script（ssh2 的 sshcrypto.node）是可选项，装不上也能跑；
    // 但 pnpm 12 默认把「跳过了 build script」当错误，这里降级为警告。
    '--config.strict-dep-builds=false',
    '--config.confirmModulesPurge=false',
  ],
  runtimeDir,
);

console.log(`\n[runtime] 完成：${runtimeDir}`);
