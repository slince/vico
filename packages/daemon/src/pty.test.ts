import { tmpdir } from 'node:os';

import { TerminalSessionManager } from '@vico/terminal';
import { createMemoryPair, ptyInputStreamId, WIRE_METHODS, WireChannel } from '@vico/wire';
import type { PtyAttachResult, WireStreamEvent } from '@vico/wire';
import type { Logger } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';

import { createPtyHandlers } from './pty.js';
import { PathWhitelist } from './whitelist.js';

/** 静默日志器（测试里不需要 pino 的输出） */
const silent = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
} as unknown as Logger;

/** 建立一对通道，执行侧挂上 pty 处理器；调用侧返回收到的帧 */
function setup() {
  const memory = createMemoryPair();
  const client = new WireChannel({ transport: memory.a });
  const server = new WireChannel({ transport: memory.b });

  const manager = new TerminalSessionManager(silent);
  const pty = createPtyHandlers({ manager, whitelist: new PathWhitelist([tmpdir()]) });

  for (const [method, handler] of Object.entries(pty.handlers)) server.register(method, handler);
  pty.bind(server);

  const output: string[] = [];
  const exits: { code: number; message?: string }[] = [];
  client.onStream((event: WireStreamEvent) => {
    if (event.type !== 'chunk') return;
    const id = event.id;
    if (id.startsWith('pty.out:')) output.push(String(event.chunk));
    else if (id.startsWith('pty.exit:')) exits.push(JSON.parse(String(event.chunk)));
  });

  return { client, server, pty, manager, output, exits };
}

/** 等投递排空（内存传输 + pty 的 IO 都是异步的） */
async function settle(ms = 120) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

const sessions: TerminalSessionManager[] = [];

afterEach(() => {
  for (const manager of sessions.splice(0)) manager.destroyAll();
});

describe('daemon pty 处理器', () => {
  it('attach 派生 shell、输入走 pty.in、输出走 pty.out', async () => {
    const { client, manager } = setup();
    sessions.push(manager);

    const result = await client.call<PtyAttachResult>(WIRE_METHODS.ptyAttach, {
      sid: 't1',
      cwd: tmpdir(),
      cols: 80,
      rows: 24,
    });

    expect(result.created).toBe(true);
    expect(result.gen).toBe(1);
    expect(typeof result.snapshot).toBe('string');

    const collected: string[] = [];
    client.onStream((event) => {
      if (event.type === 'chunk' && event.id.startsWith('pty.out:')) collected.push(String(event.chunk));
    });

    const input = client.openStream({ id: ptyInputStreamId('t1') });
    await input.write('echo vico-pty-ok\n');
    await settle(400);

    expect(collected.join('')).toContain('vico-pty-ok');
  });

  it('重复 attach 复会话并返回新 gen，旧输出流作废', async () => {
    const { client, manager } = setup();
    sessions.push(manager);

    const first = await client.call<PtyAttachResult>(WIRE_METHODS.ptyAttach, { sid: 't2', cwd: tmpdir() });
    const second = await client.call<PtyAttachResult>(WIRE_METHODS.ptyAttach, { sid: 't2', cwd: tmpdir() });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.gen).toBe(first.gen + 1);
  });

  it('resize 生效，close 后会话销毁', async () => {
    const { client, manager } = setup();
    sessions.push(manager);

    await client.call(WIRE_METHODS.ptyAttach, { sid: 't3', cwd: tmpdir(), cols: 80, rows: 24 });
    await expect(
      client.call(WIRE_METHODS.ptyResize, { sid: 't3', cols: 120, rows: 40 }),
    ).resolves.toEqual({ ok: true });

    await expect(client.call(WIRE_METHODS.ptyClose, { sid: 't3' })).resolves.toEqual({ ok: true });
    await settle(50);

    expect(manager.getSession('t3')).toBeUndefined();
  });

  it('cwd 越出白名单时拒绝', async () => {
    const { client, manager } = setup();
    sessions.push(manager);

    const error = await client
      .call(WIRE_METHODS.ptyAttach, { sid: 't4', cwd: '/definitely/not/allowed' })
      .catch((e: unknown) => e);

    expect((error as { code?: string }).code).toBe('OUTSIDE_WORKSPACE');
  });
});
