import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createMemoryPair, toBase64, WireChannel, WIRE_METHODS } from '@vico/wire';

import { createExecHandlers } from './handlers.js';
import { PathWhitelist } from './whitelist.js';

describe('createExecHandlers', () => {
  let root: string;
  let client: WireChannel;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'vico-daemon-'));

    const memory = createMemoryPair();
    const server = new WireChannel({ transport: memory.b });

    for (const [method, handler] of Object.entries(
      createExecHandlers({ whitelist: new PathWhitelist([root]), workspaceRoot: root }),
    )) {
      server.register(method, handler);
    }

    client = new WireChannel({ transport: memory.a });
  });

  afterAll(async () => {
    client.close();
    await rm(root, { recursive: true, force: true });
  });

  it('bash.exec 在工作区内执行并返回输出', async () => {
    const result = await client.call<{ stdout: string; exitCode: number }>(
      WIRE_METHODS.bashExec,
      { cmd: 'echo hello && pwd' },
    );

    expect(result.stdout).toContain('hello');
    expect(result.stdout).toContain(root);
    expect(result.exitCode).toBe(0);
  });

  it('bash.exec 拒绝越界 cwd', async () => {
    const error = await client
      .call(WIRE_METHODS.bashExec, { cmd: 'echo x', cwd: '/etc' })
      .catch((e: unknown) => e);

    expect((error as { code?: string }).code).toBe('OUTSIDE_WORKSPACE');
  });

  it('fs 写入后可读回，二进制走 base64', async () => {
    const path = join(root, 'nested/file.txt');
    await client.call(WIRE_METHODS.fsMkdir, { path: join(root, 'nested'), recursive: true });
    await client.call(WIRE_METHODS.fsWriteFile, { path, text: 'hi' });

    await expect(client.call(WIRE_METHODS.fsReadText, { path })).resolves.toEqual({ text: 'hi' });
    await expect(client.call(WIRE_METHODS.fsReadFile, { path })).resolves.toEqual({
      dataBase64: toBase64(Buffer.from('hi')),
    });
    await expect(client.call(WIRE_METHODS.fsExists, { path })).resolves.toEqual({ exists: true });
  });

  it('读不存在的文件返回 NOT_FOUND', async () => {
    const error = await client
      .call(WIRE_METHODS.fsReadText, { path: join(root, 'missing.txt') })
      .catch((e: unknown) => e);

    expect((error as { code?: string }).code).toBe('NOT_FOUND');
  });

  it('fs.unlink 删除后 exists 为 false', async () => {
    const path = join(root, 'to-delete.txt');
    await client.call(WIRE_METHODS.fsWriteFile, { path, text: 'x' });
    await client.call(WIRE_METHODS.fsUnlink, { path });

    await expect(client.call(WIRE_METHODS.fsExists, { path })).resolves.toEqual({ exists: false });
  });
});
