/**
 * OpenAI 兼容的语音合成。
 *
 * 形态：`POST {base}/audio/speech`，JSON 进、音频二进制出。
 * 服务端按句返回整段音频，因此 `streamSynthesize` 只是把响应体分块写给调用方，
 * 用来做到「首包更快」，不改变协议本身。
 */
import {
  VoiceCapabilityError,
  type AudioSink,
  type SynthesizeRequest,
  type TtsResult,
} from '@vico/voice';

export interface OpenAiSpeechOptions {
  /** 覆盖 spec.baseUrl */
  baseUrl?: string;
  /** 覆盖 spec.model（合成模型名） */
  model?: string;
  /** 合成接口路径，默认 `/audio/speech` */
  path?: string;
  /** 未配置音色时的兜底 voice */
  defaultVoice?: string;
  /** 输出容器，默认 mp3 */
  responseFormat?: string;
}

function normalizeBase(base: string): string {
  return base.replace(/\/+$/, '');
}

async function readDetail(res: Response): Promise<string> {
  return (await res.text().catch(() => '')).slice(0, 300);
}

/** 组装请求体（一次性与流式共用） */
function buildPayload(
  request: SynthesizeRequest,
  options: OpenAiSpeechOptions,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: options.model ?? request.model.model,
    input: request.text.trim(),
    voice: request.params.voice_id ?? options.defaultVoice ?? 'alloy',
    response_format: options.responseFormat ?? 'mp3',
  };
  if (request.params.speed != null) payload.speed = request.params.speed;
  return payload;
}

/** 发请求并做统一的错误处理 */
async function requestSpeech(
  request: SynthesizeRequest,
  options: OpenAiSpeechOptions,
): Promise<{res: Response; started: number}> {
  const started = Date.now();
  const base = normalizeBase(options.baseUrl ?? request.model.baseUrl ?? '');
  if (!base) throw new VoiceCapabilityError('语音合成模型缺少 Base URL', 'bad_request');
  if (!request.text.trim()) throw new VoiceCapabilityError('待合成文本为空', 'bad_request');

  let res: Response;
  try {
    res = await fetch(`${base}${options.path ?? '/audio/speech'}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${request.model.apiKey ?? ''}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(buildPayload(request, options)),
    });
  } catch (err) {
    throw new VoiceCapabilityError(`语音合成请求失败：${(err as Error).message}`, 'upstream_error');
  }

  if (!res.ok) {
    throw new VoiceCapabilityError(
      `语音合成失败（${res.status}）：${await readDetail(res)}`,
      'upstream_error',
    );
  }
  return {res, started};
}

/**
 * 一次性合成：整段音频读进内存再返回。
 *
 * @throws {VoiceCapabilityError} 缺 Base URL / 文本为空 / 上游报错
 */
export async function synthesizeWithOpenAi(
  request: SynthesizeRequest,
  options: OpenAiSpeechOptions = {},
): Promise<TtsResult> {
  const {res, started} = await requestSpeech(request, options);
  const buffer = new Uint8Array(await res.arrayBuffer());
  return {
    buffer,
    mime: res.headers.get('content-type') || 'audio/mpeg',
    durationMs: Date.now() - started,
  };
}

/**
 * 流式合成：边读响应体边交给 sink，函数返回时音频已全部写完。
 *
 * 之所以要有这个版本：`/audio/speech` 本身是 chunked 响应，
 * 一次性 `arrayBuffer()` 会把首包延迟拉到整句合成完，流式能让播放器先出声。
 */
export async function streamSynthesizeWithOpenAi(
  request: SynthesizeRequest,
  sink: AudioSink,
  options: OpenAiSpeechOptions = {},
): Promise<TtsResult> {
  const {res, started} = await requestSpeech(request, options);
  const mime = res.headers.get('content-type') || 'audio/mpeg';

  if (!res.body) {
    const buffer = new Uint8Array(await res.arrayBuffer());
    await sink.write(buffer);
    return {buffer, mime, durationMs: Date.now() - started};
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      chunks.push(value);
      total += value.byteLength;
      await sink.write(value);
    }
  } finally {
    reader.releaseLock();
  }

  const buffer = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {buffer, mime, durationMs: Date.now() - started};
}
