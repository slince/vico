// @vico/wire - 协议版本校验：双方必须完全相等

import { PROTOCOL_VERSION } from './protocol.js';

/** 版本校验结论。 */
export type VersionVerdict = { ok: true } | { ok: false; message: string };

/**
 * 校验对端声明的协议版本。
 *
 * 只认同一个版本：版本号一致才继续。不做区间协商、不为旧版让路——master 与
 * daemon 一起发布、一起升级，不存在需要长期共存的旧端；真需要灰度时再引入协商，
 * 比现在预留一套用不上的规则干净。
 *
 * @param peerVersion - 对端在 `hello` 里声明的版本
 * @returns 校验结论；不一致时带一段能直接进日志/报错的说明
 */
export function checkVersion(peerVersion: unknown): VersionVerdict {
  if (peerVersion === PROTOCOL_VERSION) return { ok: true };

  return {
    ok: false,
    message:
      `protocol version mismatch: peer reports v${String(peerVersion)}, ` +
      `this side requires v${PROTOCOL_VERSION}`,
  };
}
