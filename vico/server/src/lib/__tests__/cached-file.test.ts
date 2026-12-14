// @vico/server - CachedFile 测试（签名命中、单文件失效、并发去重、异常降级）

import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localFilesystem } from '@vico/fs';
import { CachedFile } from '../cached-file.js';

describe('CachedFile', () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'vico-cached-file-'));
    file = join(dir, 'a.md');
    await writeFile(file, 'hello', 'utf-8');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** 造一个解析函数，把文件内容大写后返回，并记录调用次数 */
  function makeLoader() {
    const load = vi.fn(async (path: string, _stat: unknown) => {
      const content = await localFilesystem.readTextFile(path);
      return content.toUpperCase();
    });
    return load;
  }

  it('首次读取调用 load，签名不变时复用缓存', async () => {
    const load = makeLoader();
    const cached = new CachedFile<string>(file, localFilesystem, load);

    await expect(cached.get()).resolves.toBe('HELLO');
    await expect(cached.get()).resolves.toBe('HELLO');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('文件变化后重新解析', async () => {
    const load = makeLoader();
    const cached = new CachedFile<string>(file, localFilesystem, load);

    await cached.get();
    await writeFile(file, 'world', 'utf-8');
    const later = new Date(Date.now() + 5_000);
    await utimes(file, later, later);

    await expect(cached.get()).resolves.toBe('WORLD');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('load 收到 stat 结果，无需自己再 stat', async () => {
    const cached = new CachedFile<string>(file, localFilesystem, async (_path, stat) => {
      expect(stat.isFile).toBe(true);
      expect(stat.size).toBe(5);
      return 'ok';
    });

    await expect(cached.get()).resolves.toBe('ok');
  });

  it('文件不存在时返回 null 且不调用 load', async () => {
    const load = makeLoader();
    const cached = new CachedFile<string>(join(dir, 'missing.md'), localFilesystem, load);

    await expect(cached.get()).resolves.toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it('load 返回 null 时不缓存，下次仍会重试', async () => {
    let attempt = 0;
    const cached = new CachedFile<string>(file, localFilesystem, async () => {
      attempt += 1;
      return attempt === 1 ? null : 'recovered';
    });

    await expect(cached.get()).resolves.toBeNull();
    await expect(cached.get()).resolves.toBe('recovered');
    expect(attempt).toBe(2);
  });

  it('并发调用只触发一次解析', async () => {
    const load = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return 'slow';
    });
    const cached = new CachedFile<string>(file, localFilesystem, load);

    const results = await Promise.all([cached.get(), cached.get(), cached.get()]);

    expect(results).toEqual(['slow', 'slow', 'slow']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('invalidate 强制下次重新解析', async () => {
    const load = makeLoader();
    const cached = new CachedFile<string>(file, localFilesystem, load);

    await cached.get();
    cached.invalidate();
    await cached.get();

    expect(load).toHaveBeenCalledTimes(2);
  });
});