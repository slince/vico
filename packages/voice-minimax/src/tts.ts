/**
 * MiniMax 语音合成（T2A v2）。
 *
 * 形态：`POST {base}/t2a_v2`，JSON 进，JSON 出 —— 音频是 `data.audio` 里的 **hex 字符串**，
 * 不是二进制流，这一点和 OpenAI 形态完全不同，所以单独成包。
 *
 * 另一处差异：业务错误走 HTTP 200 + `base_resp.status_code`，
 * 只看 HTTP 状态码会把失败当成成功。
 */
import {
  VoiceCapabilityError,
  type AudioSink,
  type SynthesizeRequest,
  type TtsResult,
} from '@vico/voice';

export interface MinimaxVoiceOptions {
  /** 覆盖 spec.baseUrl，默认 `https://api.minimaxi.com/v1` */
  baseUrl?: string;
  /** 覆盖 spec.model */
  model?: string;
  /** 合成接口路径，默认 `/t2a_v2` */
  path?: string;
  /** 未配置音色时的兜底 voice */
  defaultVoice?: string;
  /** 默认采样率 */
  defaultSampleRate?: number;
  /** 音频容器，默认 mp3 */
  format?: string;
  /** GroupId（部分账号的 URL 必须带 `?GroupId=`） */
  groupId?: string;
}

const DEFAULT_BASE = 'https://api.minimaxi.com/v1';

interface MinimaxPayload {
  model?: string;
  text: string;
  stream: boolean;
  voice_setting: {voice_id: string; speed: number; vol: number; pitch: number};
  audio_setting: {sample_rate: number; bitrate: number; format: string; channel: number};
}

/** MiniMax 的语音参数是 0–100 区间，而 Agent 侧配的是倍率，需要换算 */
function toMinimaxSpeed(speed: number | undefined): number {
  if (speed == null) return 1.0;
  // 1.0 倍 → 1；0.5 倍 → 0.5；上限 2 倍
  return Math.min(2, Math.max(0.5, speed));
}

function buildUrl(base: string, path: string, groupId?: string): string {
  const url = `${base.replace(/\/+$/, '')}${path}`;
  return groupId ? `${url}${url.includes('?') ? '&' : '?'}GroupId=${encodeURIComponent(groupId)}` : url;
}

function buildPayload(
  request: SynthesizeRequest,
  options: MinimaxVoiceOptions,
  stream: boolean,
): MinimaxPayload {
  return {
    model: options.model ?? request.model.model,
    text: request.text.trim(),
    stream,
    voice_setting: {
      voice_id: request.params.voice_id ?? options.defaultVoice ?? 'female-shaonv',
      speed: toMinimaxSpeed(request.params.speed),
      vol: 1.0,
      pitch: 0,
    },
    audio_setting: {
      sample_rate: request.params.sample_rate ?? options.defaultSampleRate ?? 32000,
      bitrate: 128000,
      format: request.params.format ?? options.format ?? 'mp3',
      channel: 1,
    },
  };
}

async function requestTts(
  request: SynthesizeRequest,
  options: MinimaxVoiceOptions,
  stream: boolean,
): Promise<{res: Response; started: number}> {
  const started = Date.now();
  const text = request.text.trim();
  if (!text) throw new VoiceCapabilityError('待合成文本为空', 'bad_request');

  const base = options.baseUrl ?? request.model.baseUrl ?? DEFAULT_BASE;
  const groupId =
    options.groupId ??
    (typeof request.model.params?.group_id === 'string' ? request.model.params.group_id : undefined);

  let res: Response;
  try {
    res = await fetch(buildUrl(base, options.path ?? '/t2a_v2', groupId), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${request.model.apiKey ?? ''}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(buildPayload(request, options, stream)),
    });
  } catch (err) {
    throw new VoiceCapabilityError(`语音合成请求失败：${(err as Error).message}`, 'upstream_error');
  }

  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    throw new VoiceCapabilityError(`语音合成失败（${res.status}）：${detail}`, 'upstream_error');
  }
  return {res, started};
}

/** 校验业务状态码：MiniMax 用 base_resp.status_code 表达失败 */
function assertBusinessOk(body: {base_resp?: {status_code?: number; status_msg?: string}}): void {
  const statusCode = body.base_resp?.status_code;
  if (statusCode != null && statusCode !== 0) {
    throw new VoiceCapabilityError(
      `语音合成失败（${statusCode}）：${body.base_resp?.status_msg ?? '未知错误'}`,
      'upstream_error',
    );
  }
}

/** hex → 字节 */
function decodeHex(hex: string): Uint8Array {
  return new Uint8Array(Buffer.from(hex, 'hex'));
}

/**
 * 一次性合成。
 *
 * @throws {VoiceCapabilityError} 文本为空 / 上游报错 / 返回空音频
 */
export async function synthesizeWithMinimax(
  request: SynthesizeRequest,
  options: MinimaxVoiceOptions = {},
): Promise<TtsResult> {
  const {res, started} = await requestTts(request, options, false);
  const body = (await res.json()) as {
    data?: {audio?: string};
    base_resp?: {status_code?: number; status_msg?: string};
  };
  assertBusinessOk(body);

  const hex = body.data?.audio;
  if (!hex) throw new VoiceCapabilityError('语音合成返回空音频', 'upstream_error');

  return {
    buffer: decodeHex(hex),
    mime: 'audio/mpeg',
    durationMs: Date.now() - started,
  };
}

/**
 * 流式合成：MiniMax 以 SSE 形式返回 `data: {json}`，每一段里带一块 hex 音频。
 *
 * 解析规则保持宽松：忽略空行与 `[DONE]`，解析失败的行走 `error` 字段报错，
 * 其余行只要 `data.audio` 非空就解码后写给 sink。
 */
export async function streamSynthesizeWithMinimax(
  request: SynthesizeRequest,
  sink: AudioSink,
  options: MinimaxVoiceOptions = {},
): Promise<TtsResult> {
  const {res, started} = await requestTts(request, options, true);
  const chunks: Uint8Array[] = [];
  let total = 0;

  const pushHex = async (hex: string | undefined): Promise<void> => {
    if (!hex) return;
    const bytes = decodeHex(hex);
    if (bytes.byteLength === 0) return;
    chunks.push(bytes);
    total += bytes.byteLength;
    await sink.write(bytes);
  };

  if (!res.body) {
    throw new VoiceCapabilityError('语音合成响应无可读数据流', 'upstream_error');
  }

  const decoder = new TextDecoder();
  let buffer = '';
  const reader = res.body.getReader();
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, {stream: true});
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line === 'data: [DONE]' || line === '[DONE]') continue;
        const payload = line.startsWith('data:') ? line.slice(5).trim() : line;
        if (!payload) continue;
        let parsed: {
          data?: {audio?: string};
          base_resp?: {status_code?: number; status_msg?: string};
          error?: string;
        };
        try {
          parsed = JSON.parse(payload) as typeof parsed;
        } catch {
          continue;
        }
        if (parsed.error) {
          throw new VoiceCapabilityError(`语音合成失败：${parsed.error}`, 'upstream_error');
        }
        assertBusinessOk(parsed);
        await pushHex(parsed.data?.audio);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (merged.byteLength === 0) {
    throw new VoiceCapabilityError('语音合成返回空音频', 'upstream_error');
  }

  return {buffer: merged, mime: 'audio/mpeg', durationMs: Date.now() - started};
}
