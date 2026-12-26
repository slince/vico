// @vico/execution - 按会话切换执行机器：bash / fs 的门面与远端来源注册

import type { Command, CommandExecutionOptions, CommandExecutor, CommandResult } from '@vico/bash';
import { Filesystem } from '@vico/fs';
import type { DirEntry, FileStat } from '@vico/fs';
import { currentExecutionEnvId } from '@vico/utils';

/**
 * 目标环境不可用。
 *
 * 单独一个类而不是普通 Error：上层要把「机器没连上」和「命令本身失败」分开，
 * 前者该提示用户去启动 daemon，后者该把输出交给模型看。
 */
export class ExecutionEnvUnavailableError extends Error {
  /** 固定错误码，与 wire 的 `ENV_OFFLINE` 对齐 */
  readonly code = 'ENV_OFFLINE';

  readonly envId: string;

  constructor(envId: string) {
    super(
      `执行环境不可用：${envId}。目标机器上的 vico-daemon 未连接或已下线，` +
        '请在该机器启动 daemon 后重试，或把执行环境切回本机。',
    );
    this.name = 'ExecutionEnvUnavailableError';
    this.envId = envId;
  }
}

/** 一个环境下要用的执行与文件能力。 */
export interface ExecutionBinding {
  bash: CommandExecutor;
  fs: Filesystem;
}

/**
 * 远端执行来源。
 *
 * 由持有连接的一方（server 的 `ExecHub`）实现：按 `envId` 找到在线通道并返回
 * 绑定；找不到返回 `undefined`，由路由层报 `ENV_OFFLINE`。
 */
export interface RemoteExecutionSource {
  resolve(envId: string): ExecutionBinding | undefined;
}

/** 构造参数。 */
export interface ExecutionRouterOptions {
  /** 本机绑定（bash 可能是 local 也可能是 ssh，由 boot 决定） */
  local: ExecutionBinding;
  /** 远端来源；未注入时任何远端 envId 都按离线处理 */
  source?: RemoteExecutionSource;
}

/**
 * 执行路由器。
 *
 * bash 工具与 fs 工具都持有它，每次调用时按 `withExecutionEnv` 注入的会话上下文
 * 决定落到哪台机器。这样工具是**进程级单例**也能按会话切换执行环境——不需要在
 * boot 时为每个环境各建一套工具。
 *
 * 关键取舍：解析在**每次调用**时做，不在 `execute` 开始后缓存。机器中途掉线时
 * 下一条命令立刻报 `ENV_OFFLINE`，而不是继续往一条已死的通道里写。
 */
export class ExecutionRouter {
  private readonly local: ExecutionBinding;

  private source?: RemoteExecutionSource;

  /** bash 门面：按当前上下文转发到本机或远端执行器。 */
  readonly bash: CommandExecutor;

  /** fs 门面：同上。 */
  readonly fs: Filesystem;

  constructor(options: ExecutionRouterOptions) {
    this.local = options.local;
    this.source = options.source;

    this.bash = new RouterCommandExecutor(() => this.resolve().bash);
    this.fs = new RouterFilesystem(() => this.resolve().fs);
  }

  /**
   * 注入远端来源。
   *
   * 允许后注入是因为连接中枢在 server 层：boot 先建好路由器，server 的 boot 钩子
   * 再把 hub 接进来。不注入时行为等价「只能本机执行」。
   *
   * @param source - 远端来源
   */
  setSource(source: RemoteExecutionSource): void {
    this.source = source;
  }

  /**
   * 解析当前上下文应使用的绑定。
   *
   * @returns 本机或远端绑定
   * @throws {ExecutionEnvUnavailableError} 指定了远端但该环境当前没有活连接
   */
  private resolve(): ExecutionBinding {
    const envId = currentExecutionEnvId();
    if (!envId) return this.local;

    const binding = this.source?.resolve(envId);
    if (!binding) throw new ExecutionEnvUnavailableError(envId);

    return binding;
  }
}

/** bash 门面：每次调用实时解析目标执行器。 */
class RouterCommandExecutor implements CommandExecutor {
  constructor(private readonly target: () => CommandExecutor) {}

  // async 而非直接返回：目标解析失败时要以 reject 形式抛给调用方，
  // 否则调用链上「resolve 抛同步异常」会绕过 await 的错误处理与 finally
  async execute(command: Command, options?: CommandExecutionOptions): Promise<CommandResult> {
    return this.target().execute(command, options);
  }
}

/** fs 门面：每个方法都实时解析目标文件系统。 */
class RouterFilesystem extends Filesystem {
  constructor(private readonly target: () => Filesystem) {
    super();
  }

  readFile(path: string): Promise<Uint8Array> {
    return this.target().readFile(path);
  }

  readTextFile(path: string): Promise<string> {
    return this.target().readTextFile(path);
  }

  writeFile(path: string, data: string | Uint8Array): Promise<void> {
    return this.target().writeFile(path, data);
  }

  readDir(path: string): Promise<DirEntry[]> {
    return this.target().readDir(path);
  }

  mkdir(path: string, options?: { recursive?: boolean }): Promise<void> {
    return this.target().mkdir(path, options);
  }

  exists(path: string): Promise<boolean> {
    return this.target().exists(path);
  }

  stat(path: string): Promise<FileStat> {
    return this.target().stat(path);
  }

  unlink(path: string): Promise<void> {
    return this.target().unlink(path);
  }
}
