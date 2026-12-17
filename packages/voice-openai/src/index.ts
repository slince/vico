// @vico/voice-openai — OpenAI 兼容的 ASR / TTS 实现
//
// 覆盖面：`POST /audio/transcriptions`、`POST /audio/speech`。
// whisper、gpt-4o-transcribe、gpt-4o-mini-tts，以及大量同形态的第三方网关都适用。
import {
  isVoiceCapabilityError,
  type AudioSink,
  type AsrResult,
  type SynthesizeRequest,
  type TranscribeRequest,
  type TtsResult,
  type VoiceProvider,
} from '@vico/voice';
import { transcribeWithOpenAi, type OpenAiTranscribeOptions } from './asr.js';
import {
  streamSynthesizeWithOpenAi,
  synthesizeWithOpenAi,
  type OpenAiSpeechOptions,
} from './tts.js';

export { transcribeWithOpenAi, type OpenAiTranscribeOptions } from './asr.js';
export {
  synthesizeWithOpenAi,
  streamSynthesizeWithOpenAi,
  type OpenAiSpeechOptions,
} from './tts.js';

export interface OpenAiVoiceOptions {
  /** 识别侧覆盖项（baseUrl / model / path） */
  asr?: OpenAiTranscribeOptions;
  /** 合成侧覆盖项（baseUrl / model / path / defaultVoice / responseFormat） */
  tts?: OpenAiSpeechOptions;
  /** 该 provider 的标识，默认 `openai`（中转网关可用自定义名） */
  id?: string;
}

/**
 * 创建 OpenAI 兼容的语音实现。
 *
 * @param options - 可选的包级覆盖项（不传则完全按 spec 走）
 */
export function createOpenAiVoice(options: OpenAiVoiceOptions = {}): VoiceProvider {
  return {
    id: options.id ?? 'openai',
    modes: ['http'],

    async transcribe(request: TranscribeRequest): Promise<AsrResult> {
      return transcribeWithOpenAi(request, options.asr);
    },

    async synthesize(request: SynthesizeRequest): Promise<TtsResult> {
      return synthesizeWithOpenAi(request, options.tts);
    },

    async streamSynthesize(request: SynthesizeRequest, sink: AudioSink): Promise<TtsResult> {
      return streamSynthesizeWithOpenAi(request, sink, options.tts);
    },
  };
}

export { isVoiceCapabilityError };
