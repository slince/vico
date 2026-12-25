import { describe, expect, it } from 'vitest';

import { createMemoryPair, toBase64, WireChannel, WireRpcError, WIRE_METHODS } from '@vico/wire';

import { RemoteFilesystem } from './remote-filesystem.js';

/** 建一对通道，filesystem 挂在 a，执行侧处理器挂在 b。 */
function setup(handlers: Record<string, (params: unknown) => unknown>) {
  const memory = createMemoryPair();
  const client = new WireChannel({ transport: memory.a });
  const server = new WireChannel({ transport: memory.b });
  for (const [method, handler] of Object.entries(handlers)) server.register(method, handler);

  return { fs: new RemoteFilesystem({ channel: client }), client, memory, server };
}

describe('RemoteFilesystem', () => {
  it('readFile 从 base64 还原二进制', async () => {
    const payload = new Uint8Array([1, 2, 3]);
    const { fs } = setup({
      [WIRE_METHODS.fsReadFile]: () => ({ dataBase64: toBase64(payload) }),
    });

    await expect(fs.readFile('/a.bin')).resolves.toEqual(payload);
  });

  it('writeFile 按类型选择 text 或 dataBase64', async () => {
    const seen: unknown[] = [];
    const { fs } = setup({
      [WIRE_METHODS.fsWriteFile]: (params) => {
        seen.push(params);
        return { ok: true };
      },
    });

    await fs.writeFile('/a.txt', 'hi');
    await fs.writeFile('/b.bin', new Uint8Array([7]));

    expect(seen).toEqual([
      { path: '/a.txt', text: 'hi' },
      { path: '/b.bin', dataBase64: toBase64(new Uint8Array([7])) },
    ]);
  });

  it('readDir 还原为 DirEntry', async () => {
    const { fs } = setup({
      [WIRE_METHODS.fsReadDir]: () => ({
        entries: [
          { name: 'a', isFile: true, isDirectory: false, isSymbolicLink: false },
          { name: 'b', isFile: false, isDirectory: true, isSymbolicLink: false },
        ],
      }),
    });

    await expect(fs.readDir('/')).resolves.toEqual([
      { name: 'a', isFile: true, isDirectory: false, isSymbolicLink: false },
      { name: 'b', isFile: false, isDirectory: true, isSymbolicLink: false },
    ]);
  });

  it('mkdir 把 recursive 透传过去', async () => {
    let received: unknown;
    const { fs } = setup({
      [WIRE_METHODS.fsMkdir]: (params) => {
        received = params;
        return { ok: true };
      },
    });

    await fs.mkdir('/x', { recursive: true });
    expect(received).toEqual({ path: '/x', recursive: true });
  });

  it('NOT_FOUND 映射为 ENOENT，保持本地语义', async () => {
    const { fs } = setup({
      [WIRE_METHODS.fsReadText]: () => {
        throw new WireRpcError({ code: 'NOT_FOUND', message: 'no such file' });
      },
    });

    const error = await fs.readTextFile('/nope').catch((e: unknown) => e);
    expect((error as NodeJS.ErrnoException).code).toBe('ENOENT');
  });

  it('超过体积上限时直接报错而不是截断', async () => {
    const memory = createMemoryPair();
    const client = new WireChannel({ transport: memory.a });
    const server = new WireChannel({ transport: memory.b });
        server.register(WIRE_METHODS.fsReadFile, () => ({ dataBase64: toBase64(new Uint8Array(64)) }));

    const fs = new RemoteFilesystem({ channel: client, maxFileBytes: 8 });

    const error = await fs.readFile('/big').catch((e: unknown) => e);
    expect((error as NodeJS.ErrnoException).code).toBe('EFBIG');
  });
});
