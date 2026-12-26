// @vico/execution - 执行路由：按会话上下文在本机与远端之间切换

import { describe, expect, it, vi } from 'vitest';

import type { Command, CommandExecutor, CommandResult } from '@vico/bash';
import { Filesystem } from '@vico/fs';
import type { DirEntry, FileStat } from '@vico/fs';
import { withExecutionEnv } from '@vico/utils';

import { ExecutionEnvUnavailableError, ExecutionRouter } from './router.js';
import type { ExecutionBinding, RemoteExecutionSource } from './router.js';

/** 记录调用并返回固定结果的假执行器。 */
function fakeBash(tag: string): CommandExecutor & { calls: Command[] } {
  const calls: Command[] = [];
  return {
    calls,
    execute(command: Command): Promise<CommandResult> {
      calls.push(command);
      return Promise.resolve({ stdout: tag, stderr: '', exitCode: 0, durationMs: 1 });
    },
  };
}

/** 只实现 readTextFile 的假文件系统。 */
class FakeFs extends Filesystem {
  constructor(private readonly tag: string) {
    super();
  }

  readFile(): Promise<Uint8Array> {
    return Promise.resolve(new Uint8Array());
  }

  readTextFile(): Promise<string> {
    return Promise.resolve(this.tag);
  }

  writeFile(): Promise<void> {
    return Promise.resolve();
  }

  readDir(): Promise<DirEntry[]> {
    return Promise.resolve([]);
  }

  mkdir(): Promise<void> {
    return Promise.resolve();
  }

  exists(): Promise<boolean> {
    return Promise.resolve(true);
  }

  stat(): Promise<FileStat> {
    return Promise.resolve({ size: 0, isFile: true, isDirectory: false, isSymbolicLink: false, mtimeMs: 0 });
  }

  unlink(): Promise<void> {
    return Promise.resolve();
  }
}

const cmd: Command = { raw: 'ls', segments: [], timeout: 1000 };

describe('ExecutionRouter', () => {
  it('无会话上下文时走本机绑定', async () => {
    const localBash = fakeBash('local');
    const router = new ExecutionRouter({ local: { bash: localBash, fs: new FakeFs('local-fs') } });

    const result = await router.bash.execute(cmd);

    expect(result.stdout).toBe('local');
    expect((await router.fs.readTextFile('/x')).toString()).toBe('local-fs');
  });

  it('上下文指定 envId 时走远端绑定', async () => {
    const localBash = fakeBash('local');
    const remoteBash = fakeBash('remote');
    const source: RemoteExecutionSource = {
      resolve: (envId) =>
        envId === 'env-1' ? { bash: remoteBash, fs: new FakeFs('remote-fs') } : undefined,
    };
    const router = new ExecutionRouter({
      local: { bash: localBash, fs: new FakeFs('local-fs') },
      source,
    });

    const output = await withExecutionEnv('env-1', () => router.bash.execute(cmd));

    expect(output.stdout).toBe('remote');
    expect(localBash.calls).toHaveLength(0);
    expect(await withExecutionEnv('env-1', () => router.fs.readTextFile('/x'))).toBe('remote-fs');
  });

  it('远端环境不在线时抛 ENV_OFFLINE，而不是退回本机', async () => {
    const localBash = fakeBash('local');
    const router = new ExecutionRouter({ local: { bash: localBash, fs: new FakeFs('local-fs') } });

    const error = await withExecutionEnv('offline', () => router.bash.execute(cmd)).catch(
      (caught: unknown) => caught as ExecutionEnvUnavailableError,
    );

    expect(error).toBeInstanceOf(ExecutionEnvUnavailableError);
    expect((error as ExecutionEnvUnavailableError).code).toBe('ENV_OFFLINE');
    // 关键：绝不能用本机执行来「兜底」，否则用户以为命令跑在远端
    expect(localBash.calls).toHaveLength(0);
  });

  it('每次调用都重新解析：环境中途下线后的下一条命令立即失败', async () => {
    const remoteBash = fakeBash('remote');
    const binding: ExecutionBinding = { bash: remoteBash, fs: new FakeFs('remote-fs') };
    let online = true;
    const router = new ExecutionRouter({
      local: { bash: fakeBash('local'), fs: new FakeFs('local-fs') },
      source: { resolve: () => (online ? binding : undefined) },
    });

    expect(await withExecutionEnv('env-1', () => router.bash.execute(cmd))).toMatchObject({
      stdout: 'remote',
    });

    online = false;
    await expect(withExecutionEnv('env-1', () => router.bash.execute(cmd))).rejects.toThrow(
      /执行环境不可用/,
    );
  });

  it('setSource 支持后注入', async () => {
    const router = new ExecutionRouter({
      local: { bash: fakeBash('local'), fs: new FakeFs('local-fs') },
    });
    const spy = vi.fn(() => ({ bash: fakeBash('late'), fs: new FakeFs('late-fs') }));

    await expect(async () => withExecutionEnv('env-2', () => router.bash.execute(cmd))).rejects.toThrow();
    router.setSource({ resolve: spy });

    expect(await withExecutionEnv('env-2', () => router.bash.execute(cmd))).toMatchObject({
      stdout: 'late',
    });
  });
});
