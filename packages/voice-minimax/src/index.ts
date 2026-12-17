// @vico/voice-minimax — MiniMax T2A v2 语音合成
//
// 与 OpenAI 形态的三点差异（也是单独成包的理由）：
//   1. 音频在 JSON 的 `data.audio` 字段里，是 hex 字符串而非二进制；
//   2. 业务错误走 HTTP 200 + `base_resp.status_code`；
//   3. 语速是 0.5–2 倍率，但字段名与取值范围和 OpenAI 不同。
import {
  type AudioSink,
  type SynthesizeRequest,
  type TtsResult,
  type VoiceProvider,
} from '@vico/voice';
import {
  streamSynthesizeWithMinimax,
  synthesizeWithMinimax,
  type MinimaxVoiceOptions,
} from './tts.js';

export {
  synthesizeWithMinimax,
  streamSynthesizeWithMinimax,
  type MinimaxVoiceOptions,
} from './tts.js';

/**
 * 创建 MiniMax 语音实现。
 *
 * 只提供合成能力：MiniMax 的识别服务形态与 OpenAI 兼容层差异更大，
 * 目前不建议在同一账号下混用，需要时再单独接。
 */
export function createMinimaxVoice(options: MinimaxVoiceOptions = {}): VoiceProvider {
  return {
    id: 'minimax',
    modes: ['http'],

    async synthesize(request: SynthesizeRequest): Promise<TtsResult> {
      return synthesizeWithMinimax(request, options);
    },

    async streamSynthesize(request: SynthesizeRequest, sink: AudioSink): Promise<TtsResult> {
      return streamSynthesizeWithMinimax(request, sink, options);
    },
  };
}
