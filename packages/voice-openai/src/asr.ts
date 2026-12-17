/**
 * OpenAI 兼容的语音识别。
 *
 * 形态：`POST {base}/audio/transcriptions`，multipart 上传整段音频，同步返回 JSON。
 * 这是目前兼容面最广的一种（whisper-1、gpt-4o-transcribe、以及绝大多数中转）。
 */
import {
  VoiceCapabilityError,
  formatForMime,
  type AsrResult,
  type TranscribeRequest,
  type VoiceAudioFormat,
} from '@vico/voice';

/** 该端点接受的容器格式（其余的需要调用方先转码） */
const SUPPORTED_FORMATS = new Set<VoiceAudioFormat>(['webm', 'ogg', 'mp3', 'mp4', 'wav']);

export interface OpenAiTranscribeOptions {
  /** 覆盖 spec.baseUrl */
  baseUrl?: string;
  /** 覆盖 spec.model（识别模型名） */
  model?: string;
  /** 识别接口路径，默认 `/audio/transcriptions` */
  path?: string;
}

/** 去掉末尾斜杠，避免拼出 `//audio/...` 这种被网关拒绝的路径 */
function normalizeBase(base: string): string {
  return base.replace(/\/+$/, '');
}

/** 从错误响应里取一段可读文本（有些网关返回 HTML，需要截断） */
async function readDetail(res: Response): Promise<string> {
  return (await res.text().catch(() => '')).slice(0, 300);
}

/**
 * 识别一段音频。
 *
 * @param request - 含模型描述、参数、音频字节
 * @param options - 包级覆盖项
 * @throws {VoiceCapabilityError} 缺 Base URL / 音频格式不支持 / 上游报错
 */
export async function transcribeWithOpenAi(
  request: TranscribeRequest,
  options: OpenAiTranscribeOptions = {},
): Promise<AsrResult> {
  const started = Date.now();
  const base = normalizeBase(options.baseUrl ?? request.model.baseUrl ?? '');
  if (!base) throw new VoiceCapabilityError('语音识别模型缺少 Base URL', 'bad_request');

  const format = formatForMime(request.audio.mime);
  if (!SUPPORTED_FORMATS.has(format)) {
    throw new VoiceCapabilityError(
      `OpenAI 兼容识别不支持 ${format} 容器，请改用 wav / mp3 / ogg / m4a`,
      'bad_request',
    );
  }

  const form = new FormData();
  // Buffer 是 Uint8Array 子类，但 Blob 的类型要求收窄一次
  const bytes = new Uint8Array(request.audio.buffer);
  form.append('file', new Blob([bytes], {type: request.audio.mime}), request.audio.filename);
  form.append('model', options.model ?? request.model.model);
  form.append('response_format', 'json');
  if (request.params.locale) form.append('language', request.params.locale);

  let res: Response;
  try {
    res = await fetch(`${base}${options.path ?? '/audio/transcriptions'}`, {
      method: 'POST',
      headers: {Authorization: `Bearer ${request.model.apiKey ?? ''}`},
      body: form,
    });
  } catch (err) {
    throw new VoiceCapabilityError(`语音识别请求失败：${(err as Error).message}`, 'upstream_error');
  }

  if (!res.ok) {
    throw new VoiceCapabilityError(
      `语音识别失败（${res.status}）：${await readDetail(res)}`,
      'upstream_error',
    );
  }

  const body = (await res.json()) as {text?: string};
  const text = (body.text ?? '').trim();
  if (!text) throw new VoiceCapabilityError('识别结果为空', 'bad_request');

  return {text, durationMs: Date.now() - started};
}
