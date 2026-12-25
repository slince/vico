import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { WireRpcError } from '@vico/wire';

import { PathWhitelist } from './whitelist.js';

describe('PathWhitelist', () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'vico-whitelist-'));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('放行根目录及其子路径', () => {
    const whitelist = new PathWhitelist([root]);

    expect(whitelist.resolve(root)).toBe(resolve(root));
    expect(whitelist.resolve(join(root, 'a/b.txt'))).toBe(resolve(root, 'a/b.txt'));
  });

  it('拒绝越界路径', () => {
    const whitelist = new PathWhitelist([root]);

    expect(() => whitelist.resolve(resolve(root, '../outside'))).toThrow(WireRpcError);
    expect(() => whitelist.resolve('/etc/passwd')).toThrow(WireRpcError);
  });

  it('前缀相同的兄弟目录不算命中', () => {
    const whitelist = new PathWhitelist(['/home/user']);
    expect(() => whitelist.resolve('/home/user-evil/x')).toThrow(WireRpcError);
  });

  it('拒绝相对路径', () => {
    const whitelist = new PathWhitelist([root]);
    expect(() => whitelist.resolve('a/b')).toThrow(WireRpcError);
  });
});
