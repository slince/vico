// @vico/exec-hub - 远程执行环境的连接中枢：鉴权、归属绑定与在线注册表

import { WireServer } from '@vico/wire/server';
import type { WirePeer } from '@vico/wire/server';
import type { EnvInfo, Frame, WireTransport } from '@vico/wire';

import type { ExecDeviceAuth, ExecDeviceManager } from './exec-device-manager.js';

/** hub 构造参数。 */
export interface ExecHubOptions {
  devices: ExecDeviceManager;
  logger: {
    info: (obj: unknown, msg?: string) => void;
    warn: (obj: unknown, msg?: string) => void;
  };
  /** 空闲超时，缺省 30s（透传 wire） */
  idleTimeoutMs?: number;
}

/**
 * 执行环境中枢。
 *
 * 一层薄封装：把 `WireServer` 的鉴权钩子接到设备表上，并补一条 wire 自己管不了的规则
 * —— **一个 envId 只能属于一个用户**。没有这条，B 用户可以故意上报 A 的 `envId` 把
 * A 的通道顶掉（后连的覆盖先连的），等于凭空获得对 A 机器的调用权。
 */
export class ExecHub {
  private readonly server: WireServer;

  private readonly devices: ExecDeviceManager;

  private readonly logger: ExecHubOptions['logger'];

  constructor(options: ExecHubOptions) {
    this.devices = options.devices;
    this.logger = options.logger;
    this.server = new WireServer({
      ...(options.idleTimeoutMs !== undefined ? { idleTimeoutMs: options.idleTimeoutMs } : {}),
      verify: async (hello, peer) => this.verify(hello, peer),
    });
  }

  /**
   * 接受一条已通过 token 鉴权的连接。
   *
   * @param transport - 已升级的传输
   * @param peer - 升级阶段确认的设备与归属用户
   * @returns 握手完成后的通道
   */
  async accept(transport: WireTransport, peer: WirePeer) {
    return this.server.accept(transport, peer);
  }

  /** 某用户当前在线的环境。 */
  listOnline(ownerId: string): EnvInfo[] {
    return this.server.listByOwner(ownerId);
  }

  /** 全部在线环境（仅运维视图使用，不要暴露给普通用户）。 */
  listAll(): EnvInfo[] {
    return this.server.list();
  }

  /** 按 envId 取通道，供执行器解析。 */
  channelOf(envId: string) {
    return this.server.get(envId);
  }

  /** 按 envId 取握手时上报的环境信息（平台 / 家目录 / 工作区根）。 */
  envOf(envId: string): EnvInfo | undefined {
    return this.server.envOf(envId);
  }

  /** 关闭所有连接（进程退出时调用）。 */
  closeAll(): void {
    this.server.closeAll(1001, 'server shutting down');
  }

  /**
   * 握手校验。
   *
   * @param hello - 握手帧
   * @param peer - 升级阶段确认的身份
   * @returns 校验结论
   */
  private async verify(
    hello: Extract<Frame, { t: 'hello' }>,
    peer: WirePeer,
  ): Promise<{ ok: true; env?: EnvInfo } | { ok: false; error: { code: 'UNAUTHORIZED' | 'BLOCKED'; message: string } }> {
    if (!peer.deviceId || !peer.ownerId) {
      return { ok: false, error: { code: 'UNAUTHORIZED', message: 'missing device identity' } };
    }

    // 临时连接（浏览器侧客户端）不注册环境，直接放行
    if (hello.role !== 'daemon') return { ok: true };

    const env = hello.env;
    if (!env?.envId) {
      return { ok: false, error: { code: 'BLOCKED', message: 'daemon must report an envId' } };
    }

    const owner = this.server.ownerOf(env.envId);
    if (owner !== undefined && owner !== peer.ownerId) {
      // 不告诉对方「这个 envId 已被谁占用」，避免枚举他人环境
      this.logger.warn(
        { envId: env.envId, ownerId: peer.ownerId },
        'Rejected daemon: envId already owned by another user',
      );
      return { ok: false, error: { code: 'UNAUTHORIZED', message: 'envId not available' } };
    }

    // 记录「这台设备最近连上的是哪个环境」，失败不影响握手
    void this.devices
      .touch(peer.deviceId, env.envId)
      .catch((error: unknown) =>
        this.logger.warn({ err: error, deviceId: peer.deviceId }, 'Failed to touch device'),
      );

    this.logger.info(
      { envId: env.envId, deviceId: peer.deviceId, ownerId: peer.ownerId, name: env.name },
      'Execution environment online',
    );

    return { ok: true, env };
  }
}

/** 设备鉴权结果到 peer 的转换：统一一处，避免路由层各写一遍。 */
export function toPeer(auth: ExecDeviceAuth): WirePeer {
  return { deviceId: auth.deviceId, ownerId: auth.ownerId };
}
