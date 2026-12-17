/**
 * 语音识别（ASR）适配层。
 *
 * 目标：把「一段用户说话的音频」换成文字，且不绑定某一家供应商。
 * 默认走 OpenAI 兼容的 `POST {base}/audio/transcriptions`（multipart），
 * 这也是目前兼容面最广的形态（whisper / gpt-4o-transcribe / 多数中转都支持）。
 *
 * 火山 Seed-ASR 走的是 openspeech 的私有二进制协议（wss `/api/v3/sauc/bigmodel`），
 * 这里先不做协议实现，直接抛 {@link VoiceCapabilityError}，
 * 让上层降级（前端退回浏览器识别或提示去模型配置页换模型），而不是把整条链路搞挂。
 */
import type {ModelConfigRow} from '../services/model/types.js';
import type {VoiceResolvedParams} from './model-resolver.js';

/** 语音能力不可用时的错误（上层据此降级，而不是当成 500） */
export class VoiceCapabilityError extends Error {
  constructor(
    message: string,
    /** 机器可读的错误码，前端用它决定降级策略 */
    readonly code: 'unsupported_provider' | 'upstream_error' | 'bad_request',
  ) {
    super(message);
    this.name = 'VoiceCapabilityError';
  }
}

/** 一段待识别音频 */
export interface AsrAudioInput {
  /** 原始音频字节 */
  buffer: Buffer;
  /** MIME 类型，如 audio/webm、audio/wav */
  mime: string;
  /** 文件名（部分供应商按后缀判格式） */
  filename: string;
}

/** 识别结果 */
export interface AsrResult {
  /** 识别出的文本（已 trim） */
  text: string;
  /** 识别耗时（毫秒），便于前端显示与排查延迟 */
  durationMs: number;
}

/**
 * 浏览器 MediaRecorder 的 MIME → 文件后缀。
 *
 * Safari 会给出 `audio/mp4`，Chrome 给 `audio/webm;codecs=opus`，
 * 供应商大多按后缀猜容器，所以这里要兜住常见的几种。
 */
function extensionFor(mime: string): string {
  const base = mime.split(';')[0]?.trim().toLowerCase() ?? '';
  if (base.includes('webm')) return 'webm';
  if (base.includes('ogg')) return 'ogg';
  if (base.includes('mp4') || base.includes('m4a') || base.includes('aac')) return 'm4a';
  if (base.includes('mpeg') || base.includes('mp3')) return 'mp3';
  if (base.includes('wav')) return 'wav';
  return 'webm';
}

/**
 * 识别一段音频。
 *
 * @param model - 解析出的 ASR 模型配置（provider / base_url / api_key / model_name）
 * @param params - 合并后的语音参数（locale 会作为 language 传给供应商）
 * @param audio - 音频数据
 * @returns 识别文本
 * @throws {VoiceCapabilityError} 供应商不支持或上游报错
 */
export async function transcribe(
  model: ModelConfigRow,
  params: VoiceResolvedParams,
  audio: AsrAudioInput,
): Promise<AsrResult> {
  if (model.provider === 'volcengine') {
    throw new VoiceCapabilityError(
      '火山 Seed-ASR 使用 openspeech 私有流式协议，当前版本尚未接入；请在模型配置里改用 OpenAI 兼容的识别模型',
      'unsupported_provider',
    );
  }

  const started = Date.now();
  const base = (model.base_url || '').replace(/\/+$/, '');
  if (!base) {
    throw new VoiceCapabilityError('语音识别模型缺少 Base URL', 'bad_request');
  }

  const form = new FormData();
  // Buffer → Uint8Array 才能被 Blob 接受（Node 的 Buffer 是 Uint8Array 子类，但类型上要收窄）
  const bytes = new Uint8Array(audio.buffer);
  form.append('file', new Blob([bytes], {type: audio.mime}), audio.filename);
  form.append('model', model.model_name);
  form.append('response_format', 'json');
  if (params.locale) form.append('language', params.locale);

  let res: Response;
  try {
    res = await fetch(`${base}/audio/transcriptions`, {
      method: 'POST',
      headers: {Authorization: `Bearer ${model.api_key}`},
      body: form,
    });
  } catch (err) {
    throw new VoiceCapabilityError(
      `语音识别请求失败：${(err as Error).message}`,
      'upstream_error',
    );
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new VoiceCapabilityError(
      `语音识别失败（${res.status}）：${detail.slice(0, 300)}`,
      'upstream_error',
    );
  }

  const body = (await res.json()) as {text?: string};
  const text = (body.text ?? '').trim();
  if (!text) {
    throw new VoiceCapabilityError('识别结果为空', 'bad_request');
  }
  return {text, durationMs: Date.now() - started};
}

/**
 * 根据浏览器上传的 MIME 推断文件名后缀。
 *
 * 单独导出供 API 层复用（前端只传 mime，文件名由服务端补）。
 */
export function audioFilename(mime: string): string {
  return `utterance.${extensionFor(mime)}`;
}
