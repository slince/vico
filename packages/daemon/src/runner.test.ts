import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ProcessRunner } from './runner.js';

describe('ProcessRunner', () => {
  let cwd: string;

  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'vico-runner-'));
  });

  afterAll(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  it('正常结束返回 stdout 与退出码', async () => {
    const runner = new ProcessRunner();
    const result = await runner.run('c1', { cmd: 'echo hi', cwd, timeoutMs: 5_000 });

    expect(result.stdout).toBe('hi\n');
    expect(result.exitCode).toBe(0);
    expect(result.cancelled).toBeUndefined();
  });

  it('cancel 能中断在途命令并标记 cancelled', async () => {
    const runner = new ProcessRunner();
    const pending = runner.run('c2', { cmd: 'sleep 30', cwd, timeoutMs: 60_000 });

    // 等 spawn 落地再取消，避免打到「还没登记」的窗口
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(runner.cancel('c2')).toBe(true);

    const result = await pending;
    expect(result.cancelled).toBe(true);
    expect(result.timedOut).toBeUndefined();
    expect(result.durationMs).toBeLessThan(10_000);
    expect(runner.size).toBe(0);
  });

  it('取消不存在的调用返回 false', () => {
    expect(new ProcessRunner().cancel('nope')).toBe(false);
  });

  it('超时被杀标记 timedOut，不与 cancelled 混淆', async () => {
    const runner = new ProcessRunner();
    const result = await runner.run('c3', { cmd: 'sleep 5', cwd, timeoutMs: 200 });

    expect(result.timedOut).toBe(true);
    expect(result.cancelled).toBeUndefined();
  });

  it('非零退出码原样返回', async () => {
    const runner = new ProcessRunner();
    const result = await runner.run('c4', { cmd: 'exit 3', cwd, timeoutMs: 5_000 });
    expect(result.exitCode).toBe(3);
  });
});
