import type { WireStream } from '@vico/wire';
import {
  createMemoryPair,
  parsePtyInputStreamId,
  ptyExitStreamId,
  ptyOutputStreamId,
  WIRE_METHODS,
  WireChannel,
} from '@vico/wire';
import { describe, expect, it } from 'vitest';

import { RemoteTerminal } from '../remote-terminal.js';

/**
 * 搭一对通道：一侧扮演执行侧 daemon（手写 pty 方法），另一侧给 `RemoteTerminal` 当上游。
 *
 * 不引 `@vico/daemon`：这里的目的是验证代理自己的行为（快照先于输出、退出流解析、
 * detach/close 语义），真实 pty 的行为在 daemon 包的测试里覆盖。
 */
function setup() {
  const memory = createMemoryPair();
  const executor = new WireChannel({ transport: memory.a });
  const caller = new WireChannel({ transport: memory.b });

  const calls: string[] = [];
  let output: WireStream | undefined;
  /** 模拟 shell 的「回显」：收到输入就往输出流里写一段 */
  let echo = true;

  executor.register(WIRE_METHODS.ptyAttach, async (params) => {
    calls.push('attach');
    const { sid, cols, rows } = params as { sid: string; cols?: number; rows?: number };
    output = executor.openStream({ id: ptyOutputStreamId(sid, 1) });
    return { sid, snapshot: 'screen-before', gen: 1, cols: cols ?? 80, rows: rows ?? 24, created: true };
  });
  executor.register(WIRE_METHODS.ptyResize, async () => {
    calls.push('resize');
    return { ok: true };
  });
  executor.register(WIRE_METHODS.ptyDetach, async () => {
    calls.push('detach');
    echo = false;
    return { ok: true };
  });
  executor.register(WIRE_METHODS.ptyClose, async () => {
    calls.push('close');
    return { ok: true };
  });

  executor.onStream((event) => {
    const sid = parsePtyInputStreamId(event.id);
    if (!sid || event.type !== 'chunk' || !output || !echo) return;
    void output.write(`echo:${String(event.chunk)}`);
  });

  return { executor, caller, calls, output: () => output };
}

/** 等投递排空 */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 30));
}

/** 收集代理抛给上层的帧，并记录顺序 */
function recorder() {
  const frames: string[] = [];
  const outputs: string[] = [];
  const exits: { code: number; message?: string }[] = [];

  return {
    frames,
    outputs,
    exits,
    events: {
      onSnapshot: (snapshot: string) => frames.push(`snapshot:${snapshot}`),
      onOutput: (chunk: Uint8Array) => outputs.push(new TextDecoder().decode(chunk)),
      onExit: (code: number, message?: string) => exits.push({ code, ...(message ? { message } : {}) }),
      onClosed: () => frames.push('closed'),
    },
  };
}

describe('RemoteTerminal', () => {
  it('attach 先给快照，之后输入回显按二进制出来', async () => {
    const { caller } = setup();
    const rec = recorder();

    const terminal = await RemoteTerminal.open({
      channel: caller,
      sid: 't1',
      cwd: '/tmp',
      events: rec.events,
    });

    expect(rec.frames).toEqual(['snapshot:screen-before']);

    await terminal.write('ls\n');
    await settle();

    expect(rec.outputs.join('')).toBe('echo:ls\n');

    terminal.detach();
    await settle();
  });

  it('exit 流解析成 onExit，带原因', async () => {
    const { caller, executor } = setup();
    const rec = recorder();

    const terminal = await RemoteTerminal.open({
      channel: caller,
      sid: 't2',
      cwd: '/tmp',
      events: rec.events,
    });

    // 执行侧结束会话：先送退出流（执行侧开、代理收）
    const exit = executor.openStream({ id: ptyExitStreamId('t2', 1) });
    await exit.write(JSON.stringify({ code: 3, message: '工作区路径不存在' }));
    exit.end();
    await settle();

    expect(rec.exits).toEqual([{ code: 3, message: '工作区路径不存在' }]);

    terminal.detach();
  });

  it('detach 只摘连接，close 才结束会话', async () => {
    const { caller, calls } = setup();

    const detached = await RemoteTerminal.open({
      channel: caller,
      sid: 't3',
      cwd: '/tmp',
      events: recorder().events,
    });
    detached.detach();
    await settle();
    expect(calls).toContain('detach');

    const closed = await RemoteTerminal.open({
      channel: caller,
      sid: 't4',
      cwd: '/tmp',
      events: recorder().events,
    });
    closed.close();
    await settle();
    expect(calls).toContain('close');
  });
});
