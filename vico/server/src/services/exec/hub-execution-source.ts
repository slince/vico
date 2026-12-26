// @vico/exec-hub - 把在线通道包装成执行路由器的远端来源

import { isAbsolute, join, relative, resolve } from 'node:path';

import { RemoteCommandExecutor } from '@vico/bash-remote';
import type { ExecutionBinding, RemoteExecutionSource } from '@vico/execution';
import { RemoteFilesystem } from '@vico/fs-remote';
import type { EnvInfo, WireChannel } from '@vico/wire';

import type { ExecHub } from './exec-hub.js';

/** 构造参数。 */
export interface HubExecutionSourceOptions {
  /** 连接中枢 */
  hub: ExecHub;
  /** 本机工作区根（会话 workspace 都在它下面），用于换算远端路径 */
  localWorkspaceRoot: string;
}

/**
 * 基于 hub 的远端执行来源。
 *
 * 只做三件事：按 `envId` 找通道、把「本机路径」换算成「执行侧路径」、按通道缓存绑定。
 * 找不到通道返回 `undefined`，由 `ExecutionRouter` 统一抛 `ENV_OFFLINE`——这里不自己
 * 决定错误文案，避免同一件事在两处有不同说法。
 *
 * 缓存的意义是让同一个 `envId` 复用同一个执行器实例（远程执行器内部只在调用期持有状态）；
 * daemon 重连后通道对象会变，所以缓存按「envId + 通道引用」判定失效。
 */
export class HubExecutionSource implements RemoteExecutionSource {
  private readonly hub: ExecHub;

  private readonly localWorkspaceRoot: string;

  /** `envId → 绑定`，通道变化即失效重建 */
  private readonly cache = new Map<string, { channel: WireChannel; binding: ExecutionBinding }>();

  constructor(options: HubExecutionSourceOptions) {
    this.hub = options.hub;
    this.localWorkspaceRoot = options.localWorkspaceRoot;
  }

  /**
   * 解析某个环境的执行能力。
   *
   * @param envId - 环境 id
   * @returns 执行绑定；该环境不在线时 `undefined`
   */
  resolve(envId: string): ExecutionBinding | undefined {
    const channel = this.hub.channelOf(envId);
    if (!channel) return undefined;

    const cached = this.cache.get(envId);
    if (cached && cached.channel === channel) return cached.binding;

    const env = this.hub.envOf(envId);
    const mapPath = (path: string): string => this.toRemotePath(path, env);

    const binding: ExecutionBinding = {
      bash: new RemoteCommandExecutor({
        channel,
        ...(env ? { remapCwd: (cwd) => (cwd ? this.toRemotePath(cwd, env) : undefined) } : {}),
      }),
      fs: new RemoteFilesystem({ channel, mapPath }),
    };

    this.cache.set(envId, { channel, binding });
    return binding;
  }

  /**
   * 本机路径 → 执行侧路径。
   *
   * 约定两台机器的工作区是「同一份目录的镜像」：本机 workspace 下的相对位置，在远端
   * 仍是 `workspaceRoot` 下的同一相对位置。落在本机 workspace 之外的路径（例如临时目录）
   * 一律折到远端 `workspaceRoot`，而不是把本机绝对路径发过去——那个路径在远端多半不存在，
   * 报错信息对用户毫无意义。
   *
   * @param path - 本机绝对路径
   * @param env - 执行侧环境信息；缺失时只能原样透传
   * @returns 执行侧绝对路径
   */
  private toRemotePath(path: string, env: EnvInfo | undefined): string {
    if (!env?.workspaceRoot || !isAbsolute(path)) return path;

    const root = resolve(this.localWorkspaceRoot);
    const rel = relative(root, resolve(path));
    const inside = rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));

    return inside ? (rel === '' ? env.workspaceRoot : join(env.workspaceRoot, rel)) : env.workspaceRoot;
  }
}

/**
 * 构造远端来源；`localWorkspaceRoot` 缺失时返回 `undefined`（等价只能本机执行）。
 *
 * @param options - 构造参数
 * @returns 远端来源
 */
export function createHubExecutionSource(options: HubExecutionSourceOptions): RemoteExecutionSource {
  return new HubExecutionSource(options);
}
