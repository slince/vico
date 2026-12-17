/**
 * 火山语音合成 —— WS 双向流式（Seed TTS 3.0）。
 *
 * `wss://voice.cn-beijing.volces.com/api/v3/text-to-speech/{voice_id}/streaming-input`
 *
 * 协议是纯 JSON 文本帧，事件为：
 *   上行 init / text / flush / close
 *   下行 ready / audio（base64 音频片）/ alignment / final / error
 *
 * 我们用最简用法：一条连接内 init → text → close，收完所有 audio 到 final。
 * 相比 HTTP 单向流式，WS 的价值在于「一次连接连续喂多句、随时打断」，
 * 但协议面更大，因此默认不走它，只在显式 `ttsMode: 'ws'` 时启用。
 */
import {randomUUID} from 'node:crypto';
import {
  VoiceCapabilityError,
  type AudioSink,
  type SynthesizeRequest,
  type TtsResult,
} from '@vico/voice';
import {authHeaders, paramString, resolveCredentials, type VolcCredentialOverrides} from '../credentials.js';
import {JsonSocket, type VolcEvent} from './json-socket.js';

export const VOLC_TTS_WS_ENDPOINT = 'wss://voice.cn-beijing.volces.com';
export const VOLC_TTS_WS_PATH = '/api/v3/text-to-speech';
export const VOLC_TTS_WS_MODEL = 'doubao-seed-tts-3.0';

export interface VolcTtsWsOptions extends VolcCredentialOverrides {
  /** 覆盖 wss 地址，默认 `wss://voice.cn-beijing.volces.com` */
  endpoint?: string;
  /** 覆盖 model_id，默认 `doubao-seed-tts-3.0` */
  modelId?: string;
  /** 未配置音色时的兜底音色 */
  voiceId?: string;
  /** 整体超时（毫秒），默认 60s */
  timeoutMs?: number;
}

/** 语速：WS 版是 0.5–2.0 倍率，直接传 */
function normalizeSpeed(speed: number | undefined): number {
  if (speed == null) return 1.0;
  return Math.min(2, Math.max(0.5, speed));
}

/**
 * 通过 WS 流式合成一句文本。
 *
 * @throws {VoiceCapabilityError} 缺凭证 / 缺音色 / 上游 error 事件 / 超时
 */
export async function streamTtsViaWs(
  request: SynthesizeRequest,
  sink: AudioSink | null,
  options: VolcTtsWsOptions = {},
): Promise<TtsResult> {
  const started = Date.now();
  const text = request.text.trim();
  if (!text) throw new VoiceCapabilityError('待合成文本为空', 'bad_request');

  const credentials = resolveCredentials(request.model, options);
  const voiceId = request.params.voice_id ?? options.voiceId ?? paramString(request.model, 'voice_id');
  if (!voiceId) {
    throw new VoiceCapabilityError('火山 WS 合成需要音色 ID：请在 Agent 或模型配置里填写 voice_id', 'bad_request');
  }

  const endpoint = options.endpoint ?? VOLC_TTS_WS_ENDPOINT;
  const url = `${endpoint.replace(/\/+$/, '')}${VOLC_TTS_WS_PATH}/${encodeURIComponent(voiceId)}/streaming-input`;
  const timeoutMs = options.timeoutMs ?? 60_000;

  const socket = await JsonSocket.open(url, {
    ...authHeaders(credentials),
    'X-Request-Id': randomUUID(),
  });

  const chunks: Uint8Array[] = [];
  let total = 0;

  const result = new Promise<TtsResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new VoiceCapabilityError('火山 WS 合成超时', 'upstream_error'));
    }, timeoutMs);

    const finish = (): void => {
      clearTimeout(timer);
      if (total === 0) {
        reject(new VoiceCapabilityError('火山 WS 合成未返回音频', 'upstream_error'));
        return;
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      resolve({
        buffer: merged,
        mime: (request.params.format ?? 'mp3') === 'mp3' ? 'audio/mpeg' : 'audio/L16',
        durationMs: Date.now() - started,
      });
    };

    socket.onMessage((event: VolcEvent) => {
      void (async () => {
        if (event.event === 'error') {
          clearTimeout(timer);
          const error = event.error as {code?: string; message?: string} | undefined;
          reject(new VoiceCapabilityError(`火山 WS 合成失败（${error?.code ?? 'unknown'}）：${error?.message ?? ''}`, 'upstream_error'));
          return;
        }
        if (event.event === 'audio' && typeof event.audio === 'string') {
          const bytes = new Uint8Array(Buffer.from(event.audio, 'base64'));
          if (bytes.byteLength > 0) {
            chunks.push(bytes);
            total += bytes.byteLength;
            if (sink) await sink.write(bytes);
          }
          return;
        }
        if (event.event === 'final') {
          socket.close();
          finish();
        }
      })();
    });

    // 连上先发 init；服务端 ready 之后才开始喂文本，这里不做严格等待，
    // 因为 ready 与首个 audio 的先后不影响「先送文本」的正确性（服务端按序处理）。
    try {
      socket.send({
        event: 'init',
        session_id: randomUUID(),
        model_id: options.modelId ?? request.model.model ?? VOLC_TTS_WS_MODEL,
        language_code: request.params.locale ?? 'zh',
        output_format: {
          format: request.params.format ?? 'mp3',
          sample_rate: request.params.sample_rate ?? 24000,
        },
        voice_settings: {speed: normalizeSpeed(request.params.speed)},
      });
      socket.send({event: 'text', content: text});
      socket.send({event: 'close'});
    } catch (err) {
      clearTimeout(timer);
      socket.close();
      reject(err instanceof VoiceCapabilityError ? err : new VoiceCapabilityError(`火山 WS 发送失败：${(err as Error).message}`, 'upstream_error'));
    }
  });

  return result;
}
