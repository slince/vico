/**
 * 火山语音合成 —— HTTP 单向流式。
 *
 * `POST /api/v3/tts/unidirectional`：一次把整句文本发过去，
 * 服务端用 HTTP Chunked 持续吐 JSON 行，每行的 `data` 是一段 base64 音频。
 *
 * 相对双向流式（WS）的取舍：拿不到「边说边改文本」，但首包依然很快（200~300ms），
 * 实现成本只有一个 fetch，够我们「一句一合成」的场景用。
 */
import {randomUUID} from 'node:crypto';
import {
  VoiceCapabilityError,
  type AudioSink,
  type SynthesizeRequest,
  type TtsResult,
} from '@vico/voice';
import {
  authHeaders,
  paramString,
  resolveCredentials,
  type VolcCredentialOverrides,
} from '../credentials.js';

export const VOLC_TTS_HTTP_ENDPOINT = 'https://openspeech.bytedance.com';
export const VOLC_TTS_HTTP_PATH = '/api/v3/tts/unidirectional';
export const VOLC_TTS_RESOURCE_ID = 'seed-tts-2.0';

export interface VolcTtsHttpOptions extends VolcCredentialOverrides {
  /** 覆盖接口地址，默认 `https://openspeech.bytedance.com` */
  endpoint?: string;
  /** 覆盖路径，默认 `/api/v3/tts/unidirectional` */
  path?: string;
  /** 覆盖 X-Api-Resource-Id，默认 `seed-tts-2.0` */
  resourceId?: string;
  /** 未配置音色时的兜底音色 */
  voiceId?: string;
  /** 请求超时（毫秒），默认 60s */
  timeoutMs?: number;
}

/** 一行流式响应 */
interface TtsStreamLine {
  code?: number;
  message?: string;
  data?: string;
  sentence?: unknown;
  usage?: unknown;
}

/**
 * 火山语速是 -50~100 的整数（100 = 2 倍速），Agent 侧配的是倍率。
 *
 * 倍率 1.0 → 0，2.0 → 100，0.5 → -50。
 */
function toSpeechRate(speed: number | undefined): number {
  if (speed == null) return 0;
  return Math.round(Math.min(2, Math.max(0.5, speed)) * 100 - 100);
}

/** 组装请求体 */
function buildBody(request: SynthesizeRequest, options: VolcTtsHttpOptions): unknown {
  return {
    user: {uid: 'vico'},
    req_params: {
      text: request.text.trim(),
      speaker: request.params.voice_id ?? options.voiceId ?? 'zh_female_vv_uranus_bigtts',
      audio_params: {
        format: request.params.format ?? 'mp3',
        sample_rate: request.params.sample_rate ?? 24000,
        speech_rate: toSpeechRate(request.params.speed),
      },
    },
  };
}

/** 逐行解析 JSONL：忽略空行，`code !== 0` 视为失败 */
function parseLine(line: string): TtsStreamLine | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as TtsStreamLine;
  } catch {
    // 少数网关会把日志混进流里，跳过而不是整条链路失败
    return null;
  }
}

/**
 * 流式合成：边收边交给 sink，返回时音频已写全。
 *
 * @throws {VoiceCapabilityError} 缺凭证 / 文本为空 / 上游返回错误码
 */
export async function streamTtsViaHttp(
  request: SynthesizeRequest,
  sink: AudioSink | null,
  options: VolcTtsHttpOptions = {},
): Promise<TtsResult> {
  const started = Date.now();
  const text = request.text.trim();
  if (!text) throw new VoiceCapabilityError('待合成文本为空', 'bad_request');

  const credentials = resolveCredentials(request.model, options);
  const endpoint = paramString(request.model, 'endpoint', options.endpoint ?? VOLC_TTS_HTTP_ENDPOINT);
  const path = options.path ?? VOLC_TTS_HTTP_PATH;
  const resourceId =
    paramString(request.model, 'resource_id', options.resourceId ?? VOLC_TTS_RESOURCE_ID) ?? VOLC_TTS_RESOURCE_ID;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 60_000);

  let res: Response;
  try {
    res = await fetch(`${endpoint!.replace(/\/+$/, '')}${path}`, {
      method: 'POST',
      headers: {
        ...authHeaders(credentials),
        'X-Api-Resource-Id': resourceId,
        'X-Api-Request-Id': randomUUID(),
        'Content-Type': 'application/json',
        Connection: 'keep-alive',
      },
      body: JSON.stringify(buildBody(request, options)),
      signal: controller.signal,
    });
  } catch (err) {
    throw new VoiceCapabilityError(`火山语音合成请求失败：${(err as Error).message}`, 'upstream_error');
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    throw new VoiceCapabilityError(`火山语音合成失败（${res.status}）：${detail}`, 'upstream_error');
  }
  if (!res.body) {
    throw new VoiceCapabilityError('火山语音合成响应无可读数据流', 'upstream_error');
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  const decoder = new TextDecoder();
  let buffer = '';
  const reader = res.body.getReader();

  const emit = async (hexOrBase64: string | undefined): Promise<void> => {
    if (!hexOrBase64) return;
    const bytes = new Uint8Array(Buffer.from(hexOrBase64, 'base64'));
    if (bytes.byteLength === 0) return;
    chunks.push(bytes);
    total += bytes.byteLength;
    if (sink) await sink.write(bytes);
  };

  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, {stream: true});
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const parsed = parseLine(line);
        if (!parsed) continue;
        if (parsed.code != null && parsed.code !== 0 && parsed.code !== 20000000) {
          throw new VoiceCapabilityError(
            `火山语音合成失败（${parsed.code}）：${parsed.message ?? '未知错误'}`,
            'upstream_error',
          );
        }
        await emit(parsed.data);
      }
    }
    // 收尾：流末尾可能残留最后一行
    const tail = parseLine(buffer);
    if (tail) {
      if (tail.code != null && tail.code !== 0 && tail.code !== 20000000) {
        throw new VoiceCapabilityError(
          `火山语音合成失败（${tail.code}）：${tail.message ?? '未知错误'}`,
          'upstream_error',
        );
      }
      await emit(tail.data);
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) {
    throw new VoiceCapabilityError('火山语音合成返回空音频', 'upstream_error');
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const format = request.params.format ?? 'mp3';
  return {
    buffer: merged,
    mime: format === 'mp3' ? 'audio/mpeg' : format === 'wav' ? 'audio/wav' : 'audio/L16',
    durationMs: Date.now() - started,
  };
}
