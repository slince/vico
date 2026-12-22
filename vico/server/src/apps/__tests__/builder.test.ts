import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { buildApp, detectRunner, verifyApp } from '../builder.js';

/** 造一个临时应用目录（目录名须符合 id 规范，所以用计数器而非随机名） */
let seq = 0;
function makeApp(files: Record<string, string>): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'vico-app-')), `app${++seq}`);
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const target = join(dir, rel);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
}

const manifest = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ id: 'demo', name: 'Demo', version: '0.0.1', ...extra });

describe('detectRunner', () => {
  it('优先 pnpm，其次 yarn / npm', () => {
    expect(detectRunner(makeApp({ 'pnpm-lock.yaml': '' }))).toBe('pnpm');
    expect(detectRunner(makeApp({ 'yarn.lock': '' }))).toBe('yarn');
    expect(detectRunner(makeApp({ 'package-lock.json': '{}' }))).toBe('npm');
    expect(detectRunner(makeApp({}))).toBe('pnpm');
  });
});

describe('verifyApp', () => {
  it('清单缺失时直接失败', async () => {
    const report = await verifyApp(makeApp({}));
    expect(report.ok).toBe(false);
    expect(report.issues[0].message).toContain('app.json');
  });

  it('清单 id 与目录名不一致时报错', async () => {
    const report = await verifyApp(makeApp({ 'app.json': manifest({ id: 'other' }) }));
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.message.includes('清单非法'))).toBe(true);
  });

  it('前端产物与后端入口齐备时通过', async () => {
    const dir = makeApp({
      'app.json': manifest({ server: { entry: 'server/index.js' } }),
      'dist/index.html': '<!doctype html>',
      'server/index.js': 'export function setup(app) { return app; }',
    });
    const name = dir.split('/').pop()!;
    writeFileSync(join(dir, 'app.json'), manifest({ id: name, server: { entry: 'server/index.js' } }));

    const report = await verifyApp(dir);
    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([]);
  });

  it('缺前端产物 / 入口不导出 setup 都算 error', async () => {
    const dir = makeApp({
      'app.json': manifest({ server: { entry: 'server/index.js' } }),
      'server/index.js': 'export const nothing = 1;',
    });
    const name = dir.split('/').pop()!;
    writeFileSync(join(dir, 'app.json'), manifest({ id: name, server: { entry: 'server/index.js' } }));

    const report = await verifyApp(dir);
    expect(report.ok).toBe(false);
    const messages = report.issues.map((i) => i.message).join('\n');
    expect(messages).toContain('前端入口缺失');
    expect(messages).toContain('未导出 setup');
  });

  it('清单声明的后端入口不存在时报错', async () => {
    const dir = makeApp({
      'app.json': manifest({ server: { entry: 'server/nope.js' } }),
      'dist/index.html': '<!doctype html>',
    });
    const name = dir.split('/').pop()!;
    writeFileSync(join(dir, 'app.json'), manifest({ id: name, server: { entry: 'server/nope.js' } }));

    const report = await verifyApp(dir);
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.message.includes('后端入口不存在'))).toBe(true);
  });
});

describe('buildApp', () => {
  it('构建失败时不抛错，返回输出与 ok=false', async () => {
    const dir = makeApp({
      'app.json': manifest(),
      'package.json': JSON.stringify({ scripts: { build: 'node -e "process.exit(3)"' } }),
    });
    const result = await buildApp(dir, { timeoutMs: 20_000 });
    expect(result.ok).toBe(false);
    expect(result.command).toBe('pnpm build');
    expect(result.frontendBuilt).toBe(false);
  }, 30_000);

  it('pnpm 应用会补一份 strictDepBuilds: false 的项目配置', async () => {
    const dir = makeApp({
      'app.json': manifest(),
      'package.json': JSON.stringify({ scripts: { build: 'node -e "process.exit(0)"' } }),
    });
    await buildApp(dir, { timeoutMs: 20_000 });
    const workspaceYaml = readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8');
    expect(workspaceYaml).toContain('strictDepBuilds: false');
  }, 30_000);

  it('构建成功后 frontendBuilt 为 true', async () => {
    const dir = makeApp({
      'app.json': manifest(),
      'package.json': JSON.stringify({
        scripts: { build: 'mkdir -p dist && echo ok > dist/index.html' },
      }),
    });
    const result = await buildApp(dir, { timeoutMs: 20_000 });
    expect(result.ok).toBe(true);
    expect(result.frontendBuilt).toBe(true);
  }, 30_000);
});
