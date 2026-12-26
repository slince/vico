// @vico/wire - 协议版本协商：两端各报一个区间，取交集

import { MIN_PROTOCOL_VERSION, PROTOCOL_VERSION } from './protocol.js';

/** 协商结论。 */
export type VersionVerdict =
  | { ok: true; version: number }
  | { ok: false; message: string };

/**
 * 协商本次连接使用的协议版本。
 *
 * 双端各声明一个闭区间 `[minVersion, version]`，同时满足两边才是可用版本。
 * 取两边 `version` 的较小值作为本次连接版本：调用方据此决定能不能推新帧。
 *
 * `minVersion` 缺失时按 `version` 处理——这是给「只认识 `version` 字段」的旧实现
 * 留的兼容路径，它声明 1 就等价于「只会 v1」。
 *
 * @param helloVersion - 对端上报的最高版本
 * @param helloMinVersion - 对端上报的最低版本（可缺省）
 * @returns 协商结果；不兼容时带一段能直接进日志/报错的说明
 */
export function negotiateVersion(
  helloVersion: unknown,
  helloMinVersion?: unknown,
): VersionVerdict {
  if (typeof helloVersion !== 'number' || !Number.isInteger(helloVersion) || helloVersion < 1) {
    return { ok: false, message: `invalid protocol version: ${String(helloVersion)}` };
  }

  // 缺省或非法都按「只会自己声明的那个版本」处理，悲观解读
  const peerMin =
    typeof helloMinVersion === 'number' && Number.isInteger(helloMinVersion) && helloMinVersion >= 1
      ? helloMinVersion
      : helloVersion;

  const lower = Math.max(MIN_PROTOCOL_VERSION, peerMin);
  const upper = Math.min(PROTOCOL_VERSION, helloVersion);

  if (lower > upper) {
    return {
      ok: false,
      message:
        `protocol version mismatch: peer supports v${peerMin}..v${helloVersion}, ` +
        `this side supports v${MIN_PROTOCOL_VERSION}..v${PROTOCOL_VERSION}`,
    };
  }

  return { ok: true, version: upper };
}
