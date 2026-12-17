/**
 * 语音能力契约层。
 *
 * 这里的类型是「服务端 / 语音包 / 各厂商实现」之间唯一的公共语言：
 *   - 上层（server）只知道自己有一份 {@link VoiceModelSpec} 和一组参数；
 *   - 下层（voice-openai / voice-volcengine / voice-minimax）只认这份 spec；
 *   - 谁也不需要 import 对方，更不需要知道数据库长什么样。
 *
 * 之所以把契约单独成包而不是塞在某个实现里：
 * 厂商包之间互相独立，任何一个都能单独删掉而不影响其它包编译。
 */

// ── 基础枚举 ──

/** 语音链路上的两种模型角色 */
export type VoiceModelKind = 'asr' | 'tts';

/**
 * 传输模式。
 *
 * - `http`：一次性请求（整段音频进、整段文本出；整句文本进、整段音频出）
 * - `ws`：长连接流式（边推音频边出字；边送文本边出音频）
 */
export type VoiceTransport = 'http' | 'ws';

// ── 模型描述 ──

/**
 * 一次语音调用所需的模型信息。
 *
 * 它刻意长得像「一条 model_configs 记录」，但只保留语音真正用得到的字段，
 * 这样语音包不必依赖 server 的数据库模型。
 */
export interface VoiceModelSpec {
  /** 厂商标识：openai / minimax / volcengine …… 决定用哪个实现 */
  provider: string;
  /** 模型名（如 whisper-1、speech-2.5-hd、seed-tts-2.0） */
  model: string;
  /** 接口地址；多数实现会在此基础上拼具体 path */
  baseUrl?: string;
  /** 新版控制台的单一 API Key */
  apiKey?: string;
  /** 旧版控制台的 App ID（火山等厂商才用） */
  appId?: string;
  /** 旧版控制台的 Access Token（火山等厂商才用） */
  accessToken?: string;
  /**
   * 厂商级附加参数（来自 `model_configs.params`）。
   *
   * 常见键：`resource_id`、`endpoint`、`transport`、`speaker`、`input_format`。
   * 各厂商实现自行读取，契约层不解释具体含义。
   */
  params?: Record<string, unknown>;
}

/**
 * 合并后的生效语音参数。
 *
 * 由「模型默认值 ← Agent 覆盖」合并而成，各厂商按自己支持的字段取值，
 * 不支持的字段直接忽略（不报错），这样换厂商不必改 Agent 配置。
 */
export interface VoiceResolvedParams {
  /** TTS 音色 id */
  voice_id?: string;
  /** 语速倍率，1 为原速 */
  speed?: number;
  /** 采样率（Hz） */
  sample_rate?: number;
  /** 音频容器格式：mp3 / pcm / ogg_opus / wav */
  format?: string;
  /** 识别 / 合成语言（BCP-47），如 zh-CN */
  locale?: string;
  /** 情绪或风格等厂商扩展参数 */
  style?: string;
}

/** Agent 级别的语音覆盖项（契约层不依赖 Agent 服务，只要形状一致即可） */
export interface VoiceAgentOverrides {
  voice_id?: string;
  speed?: number;
  locale?: string;
  style?: string;
}

// ── 音频与结果 ──

/** 一段待识别的音频 */
export interface VoiceAudioInput {
  /** 原始音频字节 */
  buffer: Uint8Array;
  /** MIME 类型，如 audio/webm、audio/wav */
  mime: string;
  /** 文件名（部分厂商按后缀判容器） */
  filename: string;
}

/** 识别结果 */
export interface AsrResult {
  /** 识别出的文本（已 trim） */
  text: string;
  /** 端到端耗时（毫秒） */
  durationMs: number;
}

/** 合成结果 */
export interface TtsResult {
  /** 音频字节 */
  buffer: Uint8Array;
  /** 音频 MIME 类型 */
  mime: string;
  /** 端到端耗时（毫秒） */
  durationMs: number;
}

// ── 调用入参 ──

/** 一次性识别请求 */
export interface TranscribeRequest {
  model: VoiceModelSpec;
  params: VoiceResolvedParams;
  audio: VoiceAudioInput;
}

/** 一次性合成请求 */
export interface SynthesizeRequest {
  model: VoiceModelSpec;
  params: VoiceResolvedParams;
  text: string;
}

/** 流式合成的音频出口（实现在收到音频片段时调用） */
export interface AudioSink {
  write(chunk: Uint8Array): void | Promise<void>;
}

// ── 流式识别 ──

/** 流式识别的音频输入约定 */
export interface StreamingAudioFormat {
  /** pcm / wav / mp3 / ogg */
  format: string;
  /** 采样率（Hz） */
  sampleRate: number;
  /** 声道数，默认 1 */
  channels?: number;
}

/** 打开一个流式识别会话的入参 */
export interface StreamingAsrOptions {
  model: VoiceModelSpec;
  params: VoiceResolvedParams;
  audio: StreamingAudioFormat;
  /** 中间结果回调（同一句会被多次刷新） */
  onPartial?: (text: string) => void;
  /** 定稿回调；`isLast` 表示整段输入结束 */
  onFinal?: (text: string, isLast: boolean) => void;
}

/** 已建立的流式识别会话 */
export interface StreamingAsrSession {
  /** 追加音频帧（裸 PCM 等，由 `audio` 约定） */
  push(chunk: Uint8Array): void | Promise<void>;
  /** 手动分句模式下提交当前句；VAD 模式下无需调用 */
  commit?(): void | Promise<void>;
  /** 结束输入并拿到拼接后的最终文本 */
  finish(): Promise<AsrResult>;
  /** 直接断开（打断 / 页面关闭时清理资源） */
  close(): Promise<void>;
}

// ── 厂商实现 ──

/**
 * 一个厂商提供的语音能力。
 *
 * 能力全部可选：只合成不识别、只识别不合成、只支持 http 都合法。
 * 上层用「方法是否存在 + 抛 VoiceCapabilityError」决定降级，而不是用类型断言猜。
 */
export interface VoiceProvider {
  /** 厂商标识，与 {@link VoiceModelSpec.provider} 对齐 */
  readonly id: string;
  /** 该实现支持的传输模式 */
  readonly modes: readonly VoiceTransport[];

  /** 一次性识别：一段音频 → 文本 */
  transcribe?(request: TranscribeRequest): Promise<AsrResult>;

  /** 一次性合成：一句文本 → 音频 */
  synthesize?(request: SynthesizeRequest): Promise<TtsResult>;

  /** 流式合成：一句文本 → 多段音频（按到达顺序写入 sink） */
  streamSynthesize?(request: SynthesizeRequest, sink: AudioSink): Promise<TtsResult>;

  /** 流式识别：持续推音频 → 持续出文本 */
  openAsrSession?(options: StreamingAsrOptions): Promise<StreamingAsrSession>;
}
