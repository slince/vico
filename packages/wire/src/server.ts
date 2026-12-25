// @vico/wire - 连接接受端：握手校验、环境注册表与空闲超时

import { WireChannel, WireRpcError } from './channel.js';
import type { WireHandler } from './channel.js';
import { PROTOCOL_VERSION } from './protocol.js';
import type { EnvInfo, Frame, WireError } from './protocol.js';
import type { WireTransport } from './transport.js';

/** 握手校验结论。 */
export type HelloVerdict = { ok: true; env?: EnvInfo } | { ok: false; error: WireError };

/** 服务端参数。 */
export interface WireServerOptions {
  /**
   * 校验握手：token 是否有效、该设备是否被允许接入。
   *
   * 校验通过时返回 `env`（daemon 角色必须给出，作为注册键）；返回 `ok: false`
   * 会下发 `hello-error` 并关闭连接。
   */
  verify: (hello: Extract<Frame, { t: 'hello' }>) => HelloVerdict | Promise<HelloVerdict>;
  /** 收到请求时使用的方法处理器（对所有连接生效） */
  handlers?: Record<string, WireHandler>;
  /** 单连接最大在途请求数 */
  maxInflight?: number;
  /** 空闲超时：这么久没收到任何帧即认定死连接，缺省 30s；设为 0 关闭检测 */
  idleTimeoutMs?: number;
}

/**
 * wire 服务端（hub 侧）。
 *
 * 职责边界刻意收窄：只管「接连接、握手、登记环境、按 envId 找通道」，不碰鉴权实现
 * （由 `verify` 注入）与业务方法（由 `handlers` 注入）。这样 server 层可以把 Hono 的
 * session / device token 校验直接接进来。
 */
export class WireServer {
  private readonly options: WireServerOptions;

  private readonly handlers: Map<string, WireHandler>;

  /** `envId → 通道`；仅在内存，进程重启后由 daemon 重连自愈 */
  private readonly registry = new Map<string, { channel: WireChannel; env: EnvInfo }>();

  constructor(options: WireServerOptions) {
    this.options = options;
    this.handlers = new Map(Object.entries(options.handlers ?? {}));
  }

  /** 注册一个方法处理器（对所有连接生效，含已建立的）。 */
  register(method: string, handler: WireHandler): void {
    this.handlers.set(method, handler);
    for (const { channel } of this.registry.values()) channel.register(method, handler);
  }

  /** 按环境 id 取通道；离线或未注册返回 `undefined`。 */
  get(envId: string): WireChannel | undefined {
    return this.registry.get(envId)?.channel;
  }

  /** 当前在线的环境列表。 */
  list(): EnvInfo[] {
    return [...this.registry.values()].map((entry) => entry.env);
  }

  /**
   * 接受一条入站连接并完成握手。
   *
   * @param transport - 已建立的传输（WebSocket 或内存对）
   * @returns 握手成功后的通道
   * @throws 版本不兼容、鉴权失败、握手超时时抛 {@link WireRpcError}，并关闭连接
   */
  async accept(transport: WireTransport): Promise<WireChannel> {
    const idleTimeoutMs = this.options.idleTimeoutMs ?? 30_000;
    const touch = createIdleGuard(idleTimeoutMs);

    // 包一层：任何入站帧都算活跃，避免长任务期间被误判离线
    const observed: WireTransport = {
      send: (data) => transport.send(data),
      close: (code, reason) => transport.close(code, reason),
      onMessage: (cb) => transport.onMessage((data) => {
        touch.bump();
        cb(data);
      }),
      onClose: (cb) => transport.onClose(cb),
    };

    const channel = new WireChannel({
      transport: observed,
      ...(this.options.maxInflight !== undefined ? { maxInflight: this.options.maxInflight } : {}),
      handlers: Object.fromEntries(this.handlers),
    });

    const hello = await waitHello(channel);
    const verdict = await this.options.verify(hello);

    if (!verdict.ok) {
      channel.sendControl({ t: 'hello-error', error: verdict.error });
      channel.close(1008, verdict.error.message);
      throw new WireRpcError(verdict.error);
    }

    if (hello.role === 'daemon' && !verdict.env) {
      const error: WireError = { code: 'INTERNAL', message: 'daemon hello without env' };
      channel.sendControl({ t: 'hello-error', error });
      channel.close(1008, error.message);
      throw new WireRpcError(error);
    }

    const envId = verdict.env?.envId ?? hello.env?.envId ?? 'client';
    channel.sendControl({ t: 'hello-ok', envId, version: PROTOCOL_VERSION });

    if (verdict.env) {
      this.registry.set(envId, { channel, env: verdict.env });
      channel.onClose(() => {
        // 只清理「自己那条」：重连后旧连接的关闭不能把新连接从表里摘掉
        if (this.registry.get(envId)?.channel === channel) this.registry.delete(envId);
      });
      touch.start(() => channel.close(1001, 'idle timeout'));
    }

    return channel;
  }

  /** 关闭所有已注册连接（进程退出时调用）。 */
  closeAll(code?: number, reason?: string): void {
    for (const { channel } of this.registry.values()) channel.close(code, reason);
    this.registry.clear();
  }
}

/** 等第一条 `hello` 帧；其它帧一律无视（握手前不该有业务帧）。 */
async function waitHello(channel: WireChannel): Promise<Extract<Frame, { t: 'hello' }>> {
  const frame = await channel.nextControl((f) => f.t === 'hello');
  return frame as Extract<Frame, { t: 'hello' }>;
}

/**
 * 空闲守卫。
 *
 * 只有稳定连接（daemon）才启动计时——握手期的临时连接不该被超时误杀。
 *
 * @param timeoutMs - 空闲阈值，`0` 表示关闭检测
 */
function createIdleGuard(timeoutMs: number): { bump: () => void; start: (onTimeout: () => void) => void } {
  let timer: NodeJS.Timeout | undefined;

  const bump = () => {
    if (!timer) return;
    timer.refresh();
  };

  const start = (onTimeout: () => void) => {
    if (timeoutMs <= 0) return;
    timer = setTimeout(onTimeout, timeoutMs);
    timer.unref?.();
  };

  return { bump, start };
}
