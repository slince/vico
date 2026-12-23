/**
 * 开发态准备：electron-vite dev 只构建 main/preload，渲染层用的是 server 托管的 web dist。
 * 所以 web 产物缺失时先补一次构建，避免窗口打开空白页。
 */
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const webDist = join(repoRoot, 'vico/web/dist/index.html');

if (!existsSync(webDist)) {
  console.log('[dev] 缺少 vico/web/dist，先构建前端 …');
  execFileSync('pnpm', ['--filter', '@vico/web', 'build'], {cwd: repoRoot, stdio: 'inherit'});
} else {
  console.log('[dev] 复用已有 vico/web/dist（想刷新请 pnpm --filter @vico/web build）');
}
