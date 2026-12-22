/**
 * 轻应用自检脚本 —— 校验 `~/vico/apps/<id>` 下的应用能否被宿主扫描、构建、托管。
 *
 * 检查项：
 *   1. 目录结构（app.json / package.json / vite.config.* / index.html）
 *   2. 清单合法性与 `id === 目录名`（复用宿主的 parseAppManifest）
 *   3. 前端构建（复用 buildApp：依赖缺失会先 install，再跑 build 脚本）
 *   4. dist/index.html 的资源路径必须是相对路径（`base: './'`）
 *   5. 后端入口能否载入并导出 setup（复用 verifyApp）
 *
 * 用法（在仓库根目录执行）：
 *   npx tsx vico/skills/light-app-creator/scripts/verify-app.ts ~/vico/apps/my-app
 *   npx tsx vico/skills/light-app-creator/scripts/verify-app.ts ~/vico/apps/my-app --no-build
 *
 * 退出码：0 = 全部关键项通过；1 = 有致命问题。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PASS = '✔';
const FAIL = '✘';
const WARN = '!';

const scriptDir = dirname(fileURLToPath(import.meta.url));
/** `vico/` 目录（skills / server / web 的父级） */
const vicoRoot = resolve(scriptDir, '../../..');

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

/** 载入宿主模块（tsx 直接吃 .ts 源码） */
async function loadHost() {
  const manifestModule = (await import(
    pathToFileURL(join(vicoRoot, 'server/src/apps/manifest.ts')).href
  )) as {
    parseAppManifest: (dir: string) => { manifest: Record<string, any>; dir: string; error?: string } | null;
    resolveFrontendEntry: (dir: string, manifest: any) => string;
  };
  const builderModule = (await import(
    pathToFileURL(join(vicoRoot, 'server/src/apps/builder.ts')).href
  )) as {
    buildApp: (dir: string, options?: { timeoutMs?: number }) => Promise<{
      ok: boolean;
      command: string;
      durationMs: number;
      output: string;
      frontendBuilt: boolean;
      entry: string;
      installed?: boolean;
    }>;
    verifyApp: (dir: string) => Promise<{
      ok: boolean;
      issues: Array<{ level: 'error' | 'warning'; message: string }>;
    }>;
  };
  return {...manifestModule, ...builderModule};
}

/** 产物资源路径检查：绝对路径说明 base 没设成 './' */
function checkAssetPaths(distDir: string) {
  const htmlPath = join(distDir, 'index.html');
  if (!existsSync(htmlPath)) return;

  const html = readFileSync(htmlPath, 'utf8');
  const absolute = [...html.matchAll(/(?:src|href)="(\/[^"]*)"/g)].map((m) => m[1]);
  if (absolute.length > 0) {
    fail(
      `产物里有绝对路径资源（${absolute.slice(0, 3).join(', ')}…），` +
        'vite.config.ts 需要 base: \'./\'，否则挂在 /app-static/<id>/ 下会 404',
    );
  } else {
    pass('产物资源路径是相对路径');
  }

  const assetsDir = join(distDir, 'assets');
  if (existsSync(assetsDir)) {
    const count = readdirSync(assetsDir).length;
    pass(`dist/assets 产物 ${count} 个文件`);
  }
}

/** 目录结构检查 */
function checkStructure(appDir: string) {
  if (!existsSync(join(appDir, 'app.json'))) fail('缺少 app.json');

  const hasPkg = existsSync(join(appDir, 'package.json'));
  const hasVite = ['vite.config.ts', 'vite.config.js', 'vite.config.mjs'].some((file) =>
    existsSync(join(appDir, file)),
  );
  if (!hasPkg) fail('缺少 package.json（服务端构建要跑它的 build 脚本）');
  if (!hasVite) warn('没有 vite.config.*，产物路径大概率不对（需要 base: \'./\'）');
  if (!existsSync(join(appDir, 'index.html'))) fail('缺少 index.html（vite 入口）');

  if (hasPkg) {
    try {
      const pkg = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')) as {
        private?: boolean;
        scripts?: Record<string, string>;
        type?: string;
      };
      if (!pkg.scripts?.build) fail('package.json 缺少 "build" 脚本');
      else pass(`build 脚本: ${pkg.scripts.build}`);
      if (!pkg.private) warn('package.json 建议加 "private": true，避免被误发布');
      if (pkg.type !== 'module') warn('package.json 建议加 "type": "module"');
    } catch {
      fail('package.json 不是合法 JSON');
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const target = args.find((arg) => !arg.startsWith('-'));
  const skipBuild = args.includes('--no-build');

  if (!target) {
    console.error(
      '用法: npx tsx vico/skills/light-app-creator/scripts/verify-app.ts <app-dir> [--no-build]',
    );
    process.exit(1);
  }

  const appDir = expand(target);
  const appId = basename(appDir);
  console.log(`检查轻应用: ${appDir}\n`);

  if (!existsSync(appDir) || !statSync(appDir).isDirectory()) {
    console.error(`${FAIL} 目录不存在: ${appDir}`);
    process.exit(1);
  }

  // 1. 目录结构 ---------------------------------------------------------------
  checkStructure(appDir);

  // 2. 清单 -------------------------------------------------------------------
  const host = await loadHost();
  const parsed = host.parseAppManifest(appDir);
  if (!parsed) {
    console.log('');
    console.error(`${FAIL} 宿主扫描不到这个应用（缺 app.json），后续检查跳过。`);
    process.exit(1);
  }
  if (parsed.error) {
    fail(`清单非法: ${parsed.error}`);
  } else {
    pass(`清单: id=${parsed.manifest.id} server=${parsed.manifest.server?.entry ?? '无'}`);
    if (parsed.manifest.id !== appId) {
      fail(`id 必须等于目录名：id=${parsed.manifest.id}，目录名=${appId}`);
    }
  }

  // 3. 前端构建 ---------------------------------------------------------------
  if (skipBuild) {
    console.log('· 跳过构建（--no-build）');
  } else {
    const result = await host.buildApp(appDir, { timeoutMs: 300_000 });
    const output = result.output.trim();
    if (output) console.log(`  ┌─ ${result.command}\n${output.replace(/^/gm, '  │ ')}`);

    if (result.ok) {
      pass(`构建通过（${(result.durationMs / 1000).toFixed(1)}s${result.installed ? '，含依赖安装' : ''}）`);
    } else {
      fail(`构建失败（${result.command}），看上面的输出`);
    }
    if (result.ok && !result.frontendBuilt) {
      fail(`构建成功但找不到前端入口：${result.entry}（检查 frontend.dist / frontend.entry）`);
    }

    // 4. 产物路径（构建失败时 dist 可能是上一次的旧产物，检查没有意义）
    if (result.ok) {
      const distDir = dirname(host.resolveFrontendEntry(appDir, parsed.manifest));
      checkAssetPaths(distDir);
    }
  }

  // 5. 后端入口 ---------------------------------------------------------------
  const report = await host.verifyApp(appDir);
  for (const issue of report.issues) {
    // 清单问题上面已经报过，别重复
    if (issue.message.includes('清单非法')) continue;
    if (issue.message.includes('前端入口缺失') && skipBuild) {
      warn(issue.message);
      continue;
    }
    if (issue.level === 'error') fail(issue.message);
    else warn(issue.message);
  }
  if (report.issues.length === 0) {
    pass(
      parsed.manifest.server
        ? '后端入口载入通过，已导出 setup'
        : '没有后端入口，跳过（纯前端应用）',
    );
  }

  // 结论 --------------------------------------------------------------------
  console.log('');
  if (failures.length === 0) {
    console.log(
      `${PASS} 全部关键项通过${warnings.length > 0 ? `（${warnings.length} 条警告）` : ''}。` +
        ' 去应用中心刷新 → 安装 → 打开。',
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
