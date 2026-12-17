// @vico/voice-volcengine — 火山引擎（豆包语音）
//
// 两种传输模式都实现了：
//   http：TTS 走 /api/v3/tts/unidirectional（chunked）、ASR 走 /api/v3/auc/bigmodel/recognize/flash（同步）
//   ws  ：TTS 走 /api/v3/text-to-speech/{voice}/streaming-input、ASR 走 /api/v3/speech-to-text/realtime
//
// 默认策略（mode 默认 `auto`）：
//   - synthesize → http（一句话一次请求，最简单、延迟已够）
//   - streamSynthesize → http 分段回传；显式 ttsMode:'ws' 时改用 WS
//   - transcribe → http（整段容器文件）
//   - openAsrSession → ws（实时识别只有 WS 有）
//
// 凭证：`api_key` 填 API Key（新版控制台）或 `appid:access_token`（旧版控制台），见 README。
import {
  VoiceCapabilityError,
  type AudioSink,
  type AsrResult,
  type StreamingAsrOptions,
  type StreamingAsrSession,
  type SynthesizeRequest,
  type TranscribeRequest,
  type TtsResult,
  type VoiceProvider,
} from '@vico/voice';
import { transcribeViaHttp, type VolcAsrHttpOptions } from './http/asr.js';
import { streamTtsViaHttp, type VolcTtsHttpOptions } from './http/tts.js';
import { openAsrSessionViaWs, type VolcAsrWsOptions } from './ws/asr.js';
import { streamTtsViaWs, type VolcTtsWsOptions } from './ws/tts.js';

export { resolveCredentials, authHeaders, type VolcCredentials } from './credentials.js';
export { transcribeViaHttp, type VolcAsrHttpOptions } from './http/asr.js';
export { streamTtsViaHttp, type VolcTtsHttpOptions } from './http/tts.js';
export { openAsrSessionViaWs, type VolcAsrWsOptions } from './ws/asr.js';
export { streamTtsViaWs, type VolcTtsWsOptions } from './ws/tts.js';

export interface VolcengineVoiceOptions {
  /** 新版控制台 API Key */
  apiKey?: string;
  /** 旧版控制台 App ID */
  appId?: string;
  /** 旧版控制台 Access Token */
  accessToken?: string;
  /**
   * 合成传输模式：
   *   - `http`（默认）：HTTP 单向流式
   *   - `ws`：Seed TTS 3.0 双向流式
   */
  ttsMode?: 'http' | 'ws';
  /** 未配置音色时的兜底音色 */
  voiceId?: string;
  /** 识别档位（仅 WS 实时识别），默认 high */
  asrDelay?: 'low' | 'medium' | 'high';
  /** 覆盖各接口地址 */
  endpoints?: {
    ttsHttp?: string;
    ttsWs?: string;
    asrHttp?: string;
    asrWs?: string;
  };
  /** 覆盖资源 ID（新版控制台按模型版本计费） */
  resourceIds?: {
    tts?: string;
    asr?: string;
  };
  /** 请求超时（毫秒），默认 60s */
  timeoutMs?: number;
}

/**
 * 创建火山语音实现。
 *
 * @param options - 包级覆盖项；具体到某次调用时，`spec` 里的 apiKey / params 优先补齐缺省值
 */
export function createVolcengineVoice(options: VolcengineVoiceOptions = {}): VoiceProvider {
  const ttsMode = options.ttsMode ?? 'http';

  const ttsHttpOptions: VolcTtsHttpOptions = {
    apiKey: options.apiKey,
    appId: options.appId,
    accessToken: options.accessToken,
    endpoint: options.endpoints?.ttsHttp,
    resourceId: options.resourceIds?.tts,
    voiceId: options.voiceId,
    timeoutMs: options.timeoutMs,
  };

  const ttsWsOptions: VolcTtsWsOptions = {
    apiKey: options.apiKey,
    appId: options.appId,
    accessToken: options.accessToken,
    endpoint: options.endpoints?.ttsWs,
    voiceId: options.voiceId,
    timeoutMs: options.timeoutMs,
  };

  const asrHttpOptions: VolcAsrHttpOptions = {
    apiKey: options.apiKey,
    appId: options.appId,
    accessToken: options.accessToken,
    endpoint: options.endpoints?.asrHttp,
    resourceId: options.resourceIds?.asr,
    timeoutMs: options.timeoutMs,
  };

  const asrWsOptions: VolcAsrWsOptions = {
    apiKey: options.apiKey,
    appId: options.appId,
    accessToken: options.accessToken,
    endpoint: options.endpoints?.asrWs,
    delay: options.asrDelay,
  };

  return {
    id: 'volcengine',
    modes: ['http', 'ws'],

    async transcribe(request: TranscribeRequest): Promise<AsrResult> {
      return transcribeViaHttp(request, asrHttpOptions);
    },

    async synthesize(request: SynthesizeRequest): Promise<TtsResult> {
      // 一次性合成两种模式都能做：WS 也是收完再返回，因此按配置选
      if (ttsMode === 'ws') return streamTtsViaWs(request, null, ttsWsOptions);
      return streamTtsViaHttp(request, null, ttsHttpOptions);
    },

    async streamSynthesize(request: SynthesizeRequest, sink: AudioSink): Promise<TtsResult> {
      if (ttsMode === 'ws') return streamTtsViaWs(request, sink, ttsWsOptions);
      return streamTtsViaHttp(request, sink, ttsHttpOptions);
    },

    async openAsrSession(streamOptions: StreamingAsrOptions): Promise<StreamingAsrSession> {
      return openAsrSessionViaWs(streamOptions, asrWsOptions);
    },
  };
}

export { VoiceCapabilityError };
