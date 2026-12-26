// @vico/exec-hub - 把在线通道包装成执行路由器的远端来源

import { RemoteCommandExecutor } from '@vico/bash-remote';
import type { ExecutionBinding, RemoteExecutionSource } from '@vico/execution';
import { RemoteFilesystem } from '@vico/fs-remote';
import type { WireChannel } from '@vico/wire';

import type { ExecHub } from './exec-hub.js';

/** 构造参数。 */
export interface HubExecutionSourceOptions {
  /** 连接中枢 */
  hub: ExecHub;
}

/**
 * 基于 hub 的远端执行来源。
 *
 * 只做两件事：按 `envId` 找通道、按通道缓存绑定。**不做路径换算**——传进来的路径
 * 原样发给执行侧，因为会话的 `workspace` 就是那台机器上的目录（切执行环境时由用户
 * 重新选择），工具的 `cwd` 与文件路径都从它派生。曾经按「master 工作区相对位置」
 * 换算过一轮，问题是它替用户猜：猜不中时把路径静默折到远端根目录，界面显示与实际
 * 访问的目录不一致。宁可报错。
 *
 * 找不到通道返回 `undefined`，由 `ExecutionRouter` 统一抛 `ENV_OFFLINE`——这里不自己
 * 决定错误文案，避免同一件事在两处有不同说法。
 *
 * 缓存的意义是让同一个 `envId` 复用同一个执行器实例（远程执行器内部只在调用期持有状态）；
 * daemon 重连后通道对象会变，所以缓存按「envId + 通道引用」判定失效。
 */
export class HubExecutionSource implements RemoteExecutionSource {
  private readonly hub: ExecHub;

  /** `envId → 绑定`，通道变化即失效重建 */
  private readonly cache = new Map<string, { channel: WireChannel; binding: ExecutionBinding }>();

  constructor(options: HubExecutionSourceOptions) {
    this.hub = options.hub;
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

    const binding: ExecutionBinding = {
      bash: new RemoteCommandExecutor({ channel }),
      fs: new RemoteFilesystem({ channel }),
    };

    this.cache.set(envId, { channel, binding });
    return binding;
  }
}

/**
 * 构造远端来源。
 *
 * @param options - 构造参数
 * @returns 远端来源
 */
export function createHubExecutionSource(options: HubExecutionSourceOptions): RemoteExecutionSource {
  return new HubExecutionSource(options);
}
