/**
 * 火山语音识别 —— WS 实时识别。
 *
 * `wss://openspeech.bytedance.com/api/v3/speech-to-text/realtime`
 *
 * 协议同样是纯 JSON 文本帧，事件语义对齐 OpenAI Realtime：
 *   上行 session.create / input_audio_buffer.append / (commit) / session.close
 *   下行 session.created / speech_started|stopped / conversation.item.input_audio_transcription.partial|completed / session.closed
 *
 * 选择 VAD 模式（`turn_detection.type = server_vad`）：
 * 断句交给服务端，我们只管按 20–100ms 的节奏喂 PCM。
 */
import {
  VoiceCapabilityError,
  type AsrResult,
  type StreamingAsrOptions,
  type StreamingAsrSession,
} from '@vico/voice';
import {authHeaders, resolveCredentials, type VolcCredentialOverrides} from '../credentials.js';
import {JsonSocket, eventId, type VolcEvent} from './json-socket.js';

export const VOLC_ASR_WS_ENDPOINT = 'wss://openspeech.bytedance.com/api/v3/speech-to-text/realtime';
export const VOLC_ASR_WS_MODEL = 'seed-asr-realtime-2.0';

export interface VolcAsrWsOptions extends VolcCredentialOverrides {
  /** 覆盖 wss 地址 */
  endpoint?: string;
  /** 覆盖识别模型，默认 `seed-asr-realtime-2.0` */
  model?: string;
  /** 识别档位：low 低延迟 / medium 折中 / high 高准确率（默认 high） */
  delay?: 'low' | 'medium' | 'high';
  /** VAD 静音判停时长（毫秒），默认 800；传 null 则用手动分句模式 */
  silenceDurationMs?: number | null;
  /** 等 session.created / session.closed 的超时（毫秒），默认 10s / 30s */
  connectTimeoutMs?: number;
  closeTimeoutMs?: number;
}

/**
 * 打开一个流式识别会话。
 *
 * @throws {VoiceCapabilityError} 缺凭证 / 握手失败 / 建会话失败
 */
export async function openAsrSessionViaWs(
  options: StreamingAsrOptions,
  overrides: VolcAsrWsOptions = {},
): Promise<StreamingAsrSession> {
  const started = Date.now();
  const credentials = resolveCredentials(options.model, overrides);
  const url = overrides.endpoint ?? VOLC_ASR_WS_ENDPOINT;
  const socket = await JsonSocket.open(url, authHeaders(credentials));

  // VAD 模式用手动分句时 turn_detection 传 null
  const useVad = overrides.silenceDurationMs !== null;
  const sessionConfig = {
    type: 'session.create',
    event_id: eventId(),
    session: {
      type: 'transcription',
      audio: {
        input: {
          format: {
            // 火山只认 pcm / wav / mp3 / ogg；wav 必须是 16bit PCM
            type: options.audio.format === 'pcm' || options.audio.format === 'wav' ? options.audio.format : 'pcm',
            rate: options.audio.sampleRate || 16_000,
          },
          transcription: {
            model: overrides.model ?? VOLC_ASR_WS_MODEL,
            delay: overrides.delay ?? 'high',
          },
          ...(useVad
            ? {turn_detection: {type: 'server_vad', silence_duration_ms: overrides.silenceDurationMs ?? 800}}
            : {turn_detection: null}),
        },
      },
    },
  };

  const finals: string[] = [];
  let pending: Uint8Array[] = [];
  let sessionReady = false;
  let lastError: VoiceCapabilityError | null = null;
  let closedResolve: (() => void) | null = null;
  const closed = new Promise<void>((resolve) => {
    closedResolve = resolve;
  });

  socket.onMessage((event: VolcEvent) => {
    if (event.type === 'session.created') {
      sessionReady = true;
      // 建会话期间攒下的音频，按顺序补发
      const buffered = pending;
      pending = [];
      for (const chunk of buffered) {
        socket.send({type: 'input_audio_buffer.append', event_id: eventId(), audio: Buffer.from(chunk).toString('base64')});
      }
      return;
    }
    if (event.type === 'conversation.item.input_audio_transcription.partial') {
      const partial = event.partial_transcript;
      if (typeof partial === 'string' && partial) options.onPartial?.(partial);
      return;
    }
    if (event.type === 'conversation.item.input_audio_transcription.completed') {
      const transcript = event.transcript;
      if (typeof transcript === 'string' && transcript.trim()) {
        finals.push(transcript.trim());
        options.onFinal?.(transcript.trim(), false);
      }
      return;
    }
    if (event.type === 'session.closed') {
      closedResolve?.();
      socket.close();
      return;
    }
    if (event.type === 'session.failed' || event.type === 'error') {
      const error = event.error as {code?: string; message?: string} | undefined;
      options.onFinal?.(finals.join(''), true);
      closedResolve?.();
      socket.close();
      // 会话级错误用 error 事件抛出，交给 finish() 的调用方处理
      lastError = new VoiceCapabilityError(
        `火山实时识别失败（${error?.code ?? 'unknown'}）：${error?.message ?? ''}`,
        'upstream_error',
      );
    }
  });

  try {
    socket.send(sessionConfig);
  } catch (err) {
    socket.close();
    throw err instanceof VoiceCapabilityError
      ? err
      : new VoiceCapabilityError(`火山实时识别建会话失败：${(err as Error).message}`, 'upstream_error');
  }

  // 等 session.created，避免音频帧在会话建立前被丢弃（同时也验证凭证有效）
  await socket.waitFor((event) => event.type === 'session.created', overrides.connectTimeoutMs ?? 10_000, 'session.created');

  return {
    push(chunk) {
      if (!chunk.byteLength) return;
      const payload = {type: 'input_audio_buffer.append', event_id: eventId(), audio: Buffer.from(chunk).toString('base64')};
      if (!sessionReady) {
        pending.push(chunk);
        return;
      }
      socket.send(payload);
    },

    commit() {
      socket.send({type: 'input_audio_buffer.commit', event_id: eventId()});
    },

    async finish(): Promise<AsrResult> {
      socket.send({type: 'session.close', event_id: eventId()});
      await Promise.race([
        closed,
        new Promise<void>((resolve) => setTimeout(resolve, overrides.closeTimeoutMs ?? 30_000)),
      ]);
      socket.close();
      if (lastError && finals.length === 0) throw lastError;

      const text = finals.join('');
      options.onFinal?.(text, true);
      if (!text) throw new VoiceCapabilityError('火山实时识别未返回文本', 'bad_request');
      return {text, durationMs: Date.now() - started};
    },

    async close() {
      socket.close();
      closedResolve?.();
    },
  };
}
