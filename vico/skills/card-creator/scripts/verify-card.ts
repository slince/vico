/**
 * 卡片自检脚本 —— 校验 `~/vico/cards/<id>` 下的一张卡片能否被宿主正常扫描、编译、取数。
 *
 * 检查项：
 *   1. 目录结构（card.json、web.tsx）
 *   2. 清单合法性（复用宿主的 CardRegistry）与 `id === 目录名`
 *   3. web.tsx 编译（复用 CardCompiler，esbuild → ESM）
 *   4. server.ts 载入 + 用 defaultConfig 试跑一次 `load()`
 *   5. 类型检查（复用仓库里的 typescript，路径映射指向真实 web/server 源码）
 *
 * 用法（在仓库根目录执行）：
 *   npx tsx vico/skills/card-creator/scripts/verify-card.ts ~/vico/cards/my-card
 *
 * 退出码：0 = 全部关键项通过；1 = 有致命问题。
 * 「上游接口暂时不可用」只警告不判失败（网络问题不该挡住卡片生成）。
 */
import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const PASS = '✔';
const FAIL = '✘';
const WARN = '!';

const scriptDir = dirname(fileURLToPath(import.meta.url));
/** `vico/` 目录（skills / server / web 的父级） */
const vicoRoot = resolve(scriptDir, '../../..');
/** 仓库根（含 apps/ cards/ vico/） */
const repoRoot = resolve(vicoRoot, '..');

const failures: string[] = [];
const warnings: string[] = [];

function pass(msg: string) {
  console.log(`${PASS} ${msg}`);
}

function fail(msg: string) {
  failures.push(msg);
  console.log(`${FAIL} ${msg}`);
}

function warn(msg: string) {
  warnings.push(msg);
  console.log(`${WARN} ${msg}`);
}

/** 展开 `~` 前缀 */
function expand(p: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return resolve(homedir(), p.slice(2));
  return resolve(p);
}

const toPosix = (p: string) => p.replace(/\\/g, '/');

/** 生成临时 tsconfig 做类型检查（路径映射指向仓库真实源码，卡片目录只做 include） */
function typecheck(cardDir: string) {
  const tscBin = join(repoRoot, 'vico/web/node_modules/typescript/bin/tsc');
  if (!existsSync(tscBin)) {
    warn(`找不到 typescript（${tscBin}），跳过类型检查`);
    return;
  }

  const tmpDir = mkdtempSync(join(tmpdir(), 'vico-card-tsc-'));
  const tsconfigPath = join(tmpDir, 'tsconfig.json');
  writeFileSync(
    tsconfigPath,
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          lib: ['ES2022', 'DOM', 'DOM.Iterable'],
          module: 'ESNext',
          moduleResolution: 'bundler',
          jsx: 'react-jsx',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          esModuleInterop: true,
          allowSyntheticDefaultImports: true,
          resolveJsonModule: true,
          forceConsistentCasingInFileNames: true,
          baseUrl: toPosix(tmpDir),
          paths: {
            react: [toPosix(join(repoRoot, 'vico/web/node_modules/@types/react'))],
            'react/*': [toPosix(join(repoRoot, 'vico/web/node_modules/@types/react/*'))],
            'react-dom/*': [toPosix(join(repoRoot, 'vico/web/node_modules/@types/react-dom/*'))],
            'vico:cards-runtime': [toPosix(join(repoRoot, 'cards/card-runtime-module.d.ts'))],
            'vico:server': [toPosix(join(repoRoot, 'vico/server/src/cards/sdk-server.ts'))],
            '@/*': [toPosix(join(repoRoot, 'vico/web/src/*'))],
          },
        },
        include: [`${toPosix(cardDir)}/**/*.ts`, `${toPosix(cardDir)}/**/*.tsx`],
        exclude: ['node_modules'],
      },
      null,
      2,
    ),
  );

  try {
    execFileSync(process.execPath, [tscBin, '--project', tsconfigPath], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    pass('类型检查通过');
  } catch (e) {
    const output = String((e as {stdout?: string}).stdout ?? '').trim();
    fail(`类型检查未通过:\n${output || String(e)}`);
  } finally {
    rmSync(tmpDir, {recursive: true, force: true});
  }
}

async function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error('用法: npx tsx vico/skills/card-creator/scripts/verify-card.ts <card-dir>');
    process.exit(1);
  }

  const cardDir = expand(arg);
  const cardId = basename(cardDir);
  console.log(`检查卡片: ${cardDir}\n`);

  if (!existsSync(cardDir)) {
    console.error(`${FAIL} 目录不存在: ${cardDir}`);
    process.exit(1);
  }

  // 1. 目录结构 ---------------------------------------------------------------
  if (!existsSync(join(cardDir, 'card.json'))) fail('缺少 card.json');
  if (!existsSync(join(cardDir, 'web.tsx')) && !existsSync(join(cardDir, 'web.ts'))) {
    fail('缺少 web.tsx（没有前端入口，添加后只会显示「缺少前端入口」）');
  }
  const hasServerFile =
    existsSync(join(cardDir, 'server.ts')) || existsSync(join(cardDir, 'server.js'));

  // 2. 清单扫描（复用宿主 registry / compiler） -------------------------------
  const registryModule = (await import(
    pathToFileURL(join(vicoRoot, 'server/src/cards/registry.ts')).href
  )) as {CardRegistry: any};
  const compilerModule = (await import(
    pathToFileURL(join(vicoRoot, 'server/src/cards/compiler.ts')).href
  )) as {CardCompiler: any; CardCompileError: any};

  const {CardRegistry} = registryModule;
  const {CardCompiler, CardCompileError} = compilerModule;

  const logger = {
    debug() {},
    info() {},
    warn: (msg: unknown) =>
      console.log(`  · ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`),
    error() {},
    child: () => logger,
  };

  // 用服务端真实的编译缓存目录：编译产物会 import 'vico:server' 展开后的第三方包，
  // 放在临时目录里 Node 解析不到 server 的 node_modules，会误报「找不到包」
  const cacheDir = join(vicoRoot, 'server/.cache/cards');
  const registry = new CardRegistry({scan_paths: [dirname(cardDir)], cache_dir: cacheDir}, logger);
  const scan = registry.scan();

  for (const err of scan.errors) fail(`清单非法: ${err.message}`);

  const pkg = scan.cards.find((item: {dir: string}) => resolve(item.dir) === cardDir);
  if (!pkg) {
    console.log('');
    console.error(`${FAIL} 宿主扫描不到这张卡片（多半是 card.json 校验失败），后续检查跳过。`);
    process.exit(1);
  }

  const manifest = pkg.manifest;
  if (manifest.id !== cardId) {
    fail(`id 必须等于目录名：id=${manifest.id}，目录名=${cardId}`);
  }
  pass(
    `清单: id=${manifest.id} size=${manifest.size} cache=${manifest.cache}s ` +
      `config=${manifest.config.length} 项 web=${pkg.hasWeb} server=${pkg.hasServer}`,
  );
  if (!pkg.hasWeb) fail('扫描结果没有前端入口（文件名必须是 web.tsx / web.ts）');

  // 3. 前端编译 --------------------------------------------------------------
  const compiler = new CardCompiler({scan_paths: [], cache_dir: cacheDir}, logger);
  if (pkg.hasWeb) {
    try {
      const out = await compiler.compileWeb(pkg);
      const size = (readFileSync(out).byteLength / 1024).toFixed(1);
      pass(`web.tsx 编译通过（${size} KB）`);
    } catch (e) {
      const msg = e instanceof CardCompileError ? e.message : String(e);
      fail(`web.tsx 编译失败:\n${msg}`);
    }
  }

  // 4. 服务端载入 + 试跑 -----------------------------------------------------
  if (hasServerFile) {
    try {
      const mod = await compiler.loadServer(pkg);
      if (typeof mod.load !== 'function') {
        fail('server.ts 必须导出 `load({config, userId})`');
      } else {
        pass('server.ts 载入通过，导出 load()');
        try {
          const result = await mod.load({config: manifest.defaultConfig, userId: 'verify-user'});
          const preview = JSON.stringify(result);
          pass(`load() 试跑成功: ${preview.length > 160 ? `${preview.slice(0, 160)}…` : preview}`);
        } catch (e) {
          const err = e as Error;
          if (err?.name === 'CardConfigError') {
            pass(`load() 按预期要求配置: ${err.message}`);
          } else {
            warn(`load() 试跑报错（可能上游不可用，也可能取值逻辑有 bug）: ${err?.message ?? err}`);
          }
        }
      }
    } catch (e) {
      const msg = e instanceof CardCompileError ? e.message : String(e);
      fail(`server.ts 编译/载入失败:\n${msg}`);
    }
  }

  // 5. 类型检查 --------------------------------------------------------------
  typecheck(cardDir);

  // 结论 --------------------------------------------------------------------
  console.log('');
  if (failures.length === 0) {
    console.log(
      `${PASS} 全部关键项通过${warnings.length > 0 ? `（${warnings.length} 条警告）` : ''}。` +
        ' 刷新页面即可在「＋ 添加卡片」里看到这张卡。',
    );
    process.exit(0);
  }

  console.log(`${FAIL} ${failures.length} 项未通过：`);
  for (const item of failures) console.log(`  - ${item.split('\n')[0]}`);
  process.exit(1);
}

main().catch((e) => {
  console.error(`${FAIL} 自检脚本异常:`, e);
  process.exit(1);
});
