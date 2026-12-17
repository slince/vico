// @vico/voice — 语音能力契约层
//
// 只放「大家都需要同意的形状」，不放任何厂商实现、不依赖数据库、不发网络请求。

export type {
  VoiceModelKind,
  VoiceTransport,
  VoiceModelSpec,
  VoiceResolvedParams,
  VoiceAgentOverrides,
  VoiceAudioInput,
  AsrResult,
  TtsResult,
  TranscribeRequest,
  SynthesizeRequest,
  AudioSink,
  StreamingAudioFormat,
  StreamingAsrOptions,
  StreamingAsrSession,
  VoiceProvider,
} from './types.js';

export { VoiceCapabilityError, isVoiceCapabilityError, type VoiceErrorCode } from './errors.js';

export {
  formatForMime,
  extensionForFormat,
  audioFilename,
  codecForMime,
  type VoiceAudioFormat,
} from './audio.js';

export { mergeVoiceParams } from './params.js';

export { createVoiceRegistry, type VoiceRegistry } from './registry.js';
