// @vico/wire - 帧编解码：JSON 序列化 + 结构校验 + base64 二进制

import type { Frame, WireErrorCode } from './protocol.js';

/**
 * 已知帧类型集合，用于解码时的一次性校验。
 *
 * 收到未知 `t` 一律视为协议错误并断开——静默忽略会让双端认知慢慢漂移。
 */
const FRAME_TYPES = new Set([
  'hello',
  'hello-ok',
  'hello-error',
  'req',
  'res',
  'blob-open',
  'blob-chunk',
  'blob-end',
  'blob-ack',
  'ping',
  'pong',
]);

/** 编码错误：构造 {@link WireError} 用。 */
export interface DecodeFailure {
  code: WireErrorCode;
  message: string;
}

/**
 * 把帧编码为可发送的字符串。
 *
 * @param frame - 待编码的帧
 * @returns JSON 字符串
 */
export function encodeFrame(frame: Frame): string {
  return JSON.stringify(frame);
}

/**
 * 解码收到的字符串为帧。
 *
 * 只做结构层面的最小校验（形态、`t`、`id`），业务字段交给方法处理器自己校验，
 * 避免协议层与业务层耦合。
 *
 * @param data - 收到的原始字符串
 * @returns 合法帧，或失败原因
 */
export function decodeFrame(data: string): { ok: true; frame: Frame } | { ok: false; error: DecodeFailure } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return { ok: false, error: { code: 'INTERNAL', message: 'malformed frame: invalid JSON' } };
  }

  if (!isRecord(parsed)) {
    return { ok: false, error: { code: 'INTERNAL', message: 'malformed frame: not an object' } };
  }

  const t = parsed.t;
  if (typeof t !== 'string' || !FRAME_TYPES.has(t)) {
    return { ok: false, error: { code: 'INTERNAL', message: `malformed frame: unknown type ${String(t)}` } };
  }

  if ((t === 'req' || t === 'res' || t.startsWith('blob-')) && typeof parsed.id !== 'string') {
    return { ok: false, error: { code: 'INTERNAL', message: 'malformed frame: missing id' } };
  }

  if (t === 'req' && typeof parsed.method !== 'string') {
    return { ok: false, error: { code: 'INTERNAL', message: 'malformed frame: missing method' } };
  }

  if (t === 'req' && parsed.blob !== undefined && typeof parsed.blob !== 'boolean') {
    return { ok: false, error: { code: 'INTERNAL', message: 'malformed frame: invalid blob flag' } };
  }

  // 载荷帧：长度必须是「非负整数」。字节块的 `len` 要和紧随其后的二进制消息严格对上，
  // 差一个字节就会让后续所有消息错位，所以这里放行前先卡死。
  if (t === 'blob-open' && parsed.bytes !== undefined) {
    if (typeof parsed.bytes !== 'number' || !Number.isInteger(parsed.bytes) || parsed.bytes < 0) {
      return { ok: false, error: { code: 'INTERNAL', message: 'malformed frame: invalid blob size' } };
    }
  }

  if (t === 'blob-ack') {
    if (typeof parsed.bytes !== 'number' || !Number.isInteger(parsed.bytes) || parsed.bytes < 0) {
      return { ok: false, error: { code: 'INTERNAL', message: 'malformed frame: invalid blob ack bytes' } };
    }
  }

  if (t === 'blob-chunk') {
    const hasLen = parsed.len !== undefined;
    const hasText = parsed.text !== undefined;
    if (hasLen === hasText) {
      return {
        ok: false,
        error: { code: 'INTERNAL', message: 'malformed frame: blob-chunk needs exactly one of len/text' },
      };
    }
    if (hasLen && (typeof parsed.len !== 'number' || !Number.isInteger(parsed.len) || parsed.len < 0)) {
      return { ok: false, error: { code: 'INTERNAL', message: 'malformed frame: invalid blob chunk length' } };
    }
    if (hasText && typeof parsed.text !== 'string') {
      return { ok: false, error: { code: 'INTERNAL', message: 'malformed frame: blob text must be a string' } };
    }
  }

  return { ok: true, frame: parsed as Frame };
}

/**
 * `Uint8Array` 转 base64。
 *
 * 用 `Buffer` 而非 `btoa`：本包两端都是 Node 进程，`Buffer` 对任意字节安全，
 * 且大文件走原生实现更快。
 *
 * @param data - 二进制内容
 * @returns base64 字符串
 */
export function toBase64(data: Uint8Array): string {
  return Buffer.from(data).toString('base64');
}

/**
 * base64 转 `Uint8Array`（与 {@link toBase64} 配对）。
 *
 * @param data - base64 字符串
 * @returns 二进制内容
 */
export function fromBase64(data: string): Uint8Array {
  return new Uint8Array(Buffer.from(data, 'base64'));
}

/** 判定值是否为普通对象（排除 null / 数组）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
