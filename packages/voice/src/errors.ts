/**
 * 语音能力错误。
 *
 * 上层（HTTP 路由）靠 `code` 决定返回什么状态码，而不是去匹配错误文案：
 *   - `unsupported_provider` → 501：这个厂商还没有实现（或没装对应包）
 *   - `unsupported_mode`     → 501：厂商支持语音，但不支持当前传输模式
 *   - `bad_request`          → 400：参数/音频格式不对，改配置或改调用
 *   - `upstream_error`       → 502：厂商返回了错误，属于对方问题
 */
export type VoiceErrorCode =
  | 'unsupported_provider'
  | 'unsupported_mode'
  | 'bad_request'
  | 'upstream_error';

export class VoiceCapabilityError extends Error {
  readonly code: VoiceErrorCode;

  constructor(message: string, code: VoiceErrorCode) {
    super(message);
    this.name = 'VoiceCapabilityError';
    this.code = code;
  }
}

/** 判断任意值是否是语音能力错误（跨包传递后 instanceof 仍可用，同一次加载内） */
export function isVoiceCapabilityError(err: unknown): err is VoiceCapabilityError {
  return err instanceof VoiceCapabilityError;
}
