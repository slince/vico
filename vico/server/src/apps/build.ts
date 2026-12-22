/**
 * 轻应用构建 CLI — 在应用目录执行前端构建，产物输出到清单声明的 frontend.dist。
 *
 * 用法：
 *   pnpm --filter @vico/server app:build            # 构建全部应用
 *   pnpm --filter @vico/server app:build snake-demo # 只构建指定应用
 *
 * 实际构建逻辑在 `apps/builder.ts`，与 HTTP 接口 `POST /api/v1/apps/:id/build` 共用一份实现；
 * 扫描范围与运行时一致（仓库 `apps/` + 用户目录 `~/vico/apps`）。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

import { buildApp } from './builder.js';
import { expandPath, isAppDir } from './manifest.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = process.env.CONFIG_PATH || resolve(__dirname, '../../server.config.yaml');

/** 读取 server.config.yaml 中 apps.scan_paths（缺省为仓库 apps/ + 用户目录） */
function scanPaths(): string[] {
  try {
    const config = parse(readFileSync(CONFIG_PATH, 'utf8')) as { apps?: { scan_paths?: string[] } };
    return config.apps?.scan_paths ?? ['../../apps', '~/vico/apps'];
  } catch {
    return ['../../apps', '~/vico/apps'];
  }
}

/** 收集待构建应用目录（同名以靠前扫描路径为准） */
function collectApps(only?: string): Array<{ id: string; dir: string }> {
  const apps: Array<{ id: string; dir: string }> = [];
  const seen = new Set<string>();

  for (const scanPath of scanPaths()) {
    const root = expandPath(scanPath);
    if (!existsSync(root) || !statSync(root).isDirectory()) continue;

    for (const entry of readdirSync(root)) {
      if (entry.startsWith('.') || entry === 'node_modules' || entry === 'dist') continue;
      if (seen.has(entry)) continue;
      const dir = join(root, entry);
      if (!isAppDir(dir)) continue;
      if (only && entry !== only) continue;
      seen.add(entry);
      apps.push({ id: entry, dir });
    }
  }

  return apps;
}

const only = process.argv[2];
const apps = collectApps(only);
if (apps.length === 0) {
  console.error(only ? `未找到应用 ${only}` : '未在 scan_paths 中找到任何应用');
  process.exit(1);
}

let failed = false;
for (const app of apps) {
  console.log(`\n▶ Building ${app.id} (${app.dir})`);
  const result = await buildApp(app.dir);
  const output = result.output.trim();
  if (output) console.log(output);

  if (result.ok && result.frontendBuilt) {
    console.log(`✔ Built ${app.id} in ${(result.durationMs / 1000).toFixed(1)}s`);
  } else if (result.ok) {
    console.error(`✖ 构建成功但找不到前端入口：${result.entry}`);
    failed = true;
  } else {
    console.error(`✖ Build failed for ${app.id}`);
    failed = true;
  }
}

process.exit(failed ? 1 : 0);
