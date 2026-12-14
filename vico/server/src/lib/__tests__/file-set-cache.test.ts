// @vico/server - FileSetCache 测试（集合校验、对象回收、单文件失效不影响其它成员）

import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localFilesystem } from '@vico/fs';
import { FileSetCache } from '../file-set-cache.js';

describe('FileSetCache', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'vico-file-set-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** 造一个「把文件内容大写」的缓存，load 计数 */
  function makeCache(list?: (dir: string) => Promise<string[]>) {
    const load = vi.fn(async (path: string) => {
      const content = await localFilesystem.readTextFile(path);
      return content.toUpperCase();
    });
    const cache = new FileSetCache<string>({
      list: list ?? (async (d) => (await localFilesystem.readDir(d)).filter((e) => e.isFile).map((e) => join(d, e.name))),
      load,
    });
    return { cache, load };
  }

  it('collect 返回路径到解析结果的映射', async () => {
    await writeFile(join(dir, 'a.md'), 'a', 'utf-8');
    await writeFile(join(dir, 'b.md'), 'b', 'utf-8');
    const { cache } = makeCache();

    const result = await cache.collect(dir, localFilesystem);

    expect([...result.keys()]).toEqual([join(dir, 'a.md'), join(dir, 'b.md')]);
    expect([...result.values()]).toEqual(['A', 'B']);
  });

  it('只有一个文件变化时，其余成员不重新解析', async () => {
    await writeFile(join(dir, 'a.md'), 'a', 'utf-8');
    await writeFile(join(dir, 'b.md'), 'b', 'utf-8');
    const { cache, load } = makeCache();

    await cache.collect(dir, localFilesystem);
    expect(load).toHaveBeenCalledTimes(2);

    // 只改 a.md
    await writeFile(join(dir, 'a.md'), 'aa', 'utf-8');
    const later = new Date(Date.now() + 5_000);
    await utimes(join(dir, 'a.md'), later, later);

    const second = await cache.collect(dir, localFilesystem);

    expect(load).toHaveBeenCalledTimes(3); // 只多解析了 a.md
    expect(second.get(join(dir, 'a.md'))).toBe('AA');
    expect(second.get(join(dir, 'b.md'))).toBe('B');
  });

  it('未变化的成员复用同一个对象引用', async () => {
    await writeFile(join(dir, 'a.md'), 'a', 'utf-8');
    const { cache } = makeCache();

    const first = await cache.collect(dir, localFilesystem);
    const second = await cache.collect(dir, localFilesystem);

    expect(second.get(join(dir, 'a.md'))).toBe(first.get(join(dir, 'a.md')));
  });

  it('文件消失后其缓存对象被回收', async () => {
    await writeFile(join(dir, 'a.md'), 'a', 'utf-8');
    await writeFile(join(dir, 'b.md'), 'b', 'utf-8');
    const { cache } = makeCache();

    await cache.collect(dir, localFilesystem);
    expect(cache.size).toBe(2);

    await rm(join(dir, 'b.md'));
    const result = await cache.collect(dir, localFilesystem);

    expect(result.has(join(dir, 'b.md'))).toBe(false);
    expect(cache.size).toBe(1);
  });

  it('collectPaths 跳过目录枚举', async () => {
    await writeFile(join(dir, 'a.md'), 'a', 'utf-8');
    await writeFile(join(dir, 'b.md'), 'b', 'utf-8');
    const load = vi.fn(async (path: string) => (await localFilesystem.readTextFile(path)).toUpperCase());
    const cache = new FileSetCache<string>({
      list: async () => {
        throw new Error('不应被调用');
      },
      load,
    });

    const result = await cache.collectPaths(dir, [join(dir, 'a.md')], localFilesystem);

    expect([...result.values()]).toEqual(['A']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('collectPaths 会回收不在新集合里的对象', async () => {
    await writeFile(join(dir, 'a.md'), 'a', 'utf-8');
    await writeFile(join(dir, 'b.md'), 'b', 'utf-8');
    const { cache } = makeCache();

    await cache.collectPaths(dir, [join(dir, 'a.md'), join(dir, 'b.md')], localFilesystem);
    expect(cache.size).toBe(2);

    await cache.collectPaths(dir, [join(dir, 'a.md')], localFilesystem);
    expect(cache.size).toBe(1);
  });

  it('clearBySuffix 只清理匹配路径', async () => {
    const other = await mkdtemp(join(tmpdir(), 'vico-file-set-other-'));
    try {
      await writeFile(join(dir, 'a.md'), 'a', 'utf-8');
      await writeFile(join(other, 'b.md'), 'b', 'utf-8');
      const { cache } = makeCache();

      await cache.collect(dir, localFilesystem);
      await cache.collect(other, localFilesystem);
      expect(cache.size).toBe(2);

      cache.clearBySuffix(`/${dir.split('/').pop()}`);
      expect(cache.size).toBe(1);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  it('load 抛错时向上冒泡', async () => {
    await writeFile(join(dir, 'a.md'), 'a', 'utf-8');
    const cache = new FileSetCache<string>({
      list: async (d) => [join(d, 'a.md')],
      load: async () => {
        throw new Error('boom');
      },
    });

    await expect(cache.collect(dir, localFilesystem)).rejects.toThrow('boom');
  });
});