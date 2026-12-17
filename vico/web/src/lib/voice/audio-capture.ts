/**
 * 麦克风采集 + 一段话（utterance）切分。
 *
 * 为什么在浏览器做 VAD 而不是服务端：
 *   1. 省一次「静音也上传」的流量和识别费用；
 *   2. 打断（barge-in）必须在本地几十毫秒内响应，走一圈服务端来不及；
 *   3. 端点判定（说完停顿多久算一句）是可感知体验，放在客户端更好调。
 *
 * 采集策略：电平（RMS）门限 + 双阈值时长
 *   - 连续 150ms 超过门限 → 认为开始说话，开始录音；
 *   - 连续 800ms 低于门限 → 认为说完，结束并交出一段 Blob；
 *   - 说话期间持续回调 level，供 UI 画波形/光球。
 */

/** 采集参数（默认值经过移动端与桌面端折中） */
export interface RecorderOptions {
  /** 起始说话的 RMS 门限（0-1），环境吵时可调高 */
  startThreshold?: number;
  /** 维持说话状态的 RMS 门限，通常略低于 startThreshold（回滞，避免抖动） */
  sustainThreshold?: number;
  /** 判定"开始说话"需要持续的时间（毫秒） */
  onsetMs?: number;
  /** 判定"说完了"需要的静音时长（毫秒） */
  silenceMs?: number;
  /** 单段最长录音（毫秒），防止一直说导致内存涨 */
  maxUtteranceMs?: number;
  /** 一段话录完的回调 */
  onUtterance: (audio: Blob, meta: { durationMs: number }) => void;
  /** 实时电平（0-1），用于驱动界面动画 */
  onLevel?: (level: number) => void;
  /** 检测到人声开始的回调：语音模式用它做"打断" */
  onSpeechStart?: () => void;
  /** 采集失败（无麦克风权限等） */
  onError?: (err: Error) => void;
}

/** 支持的录音 MIME，按偏好排序（opus 体积最小，Safari 只支持 mp4） */
const PREFERRED_MIME = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

/** 挑一个当前浏览器支持的 MIME */
function pickMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return PREFERRED_MIME.find((m) => MediaRecorder.isTypeSupported(m));
}

/**
 * 麦克风采集器。
 *
 * 用法：`await recorder.start()` 开始监听；`recorder.stop()` 释放麦克风。
 * 采集器自身不关心业务状态，只负责"把用户说的话切成一段段 Blob"。
 */
export class UtteranceRecorder {
  private readonly options: Required<
    Pick<
      RecorderOptions,
      'startThreshold' | 'sustainThreshold' | 'onsetMs' | 'silenceMs' | 'maxUtteranceMs'
    >
  > &
    RecorderOptions;

  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private rafId = 0;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private speaking = false;
  private speechStartedAt = 0;
  private aboveSince = 0;
  private belowSince = 0;
  private running = false;

  constructor(options: RecorderOptions) {
    this.options = {
      startThreshold: 0.035,
      sustainThreshold: 0.02,
      onsetMs: 150,
      silenceMs: 800,
      maxUtteranceMs: 30_000,
      ...options,
    };
  }

  /** 请求麦克风并开始监听（需要用户手势触发，否则浏览器会拒绝） */
  async start(): Promise<void> {
    if (this.running) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
    this.stream = stream;
    // 采样率不强求 16k：AnalyserNode 用于电平判断，实际编码交给 MediaRecorder
    const ctx = new AudioContext();
    this.audioContext = ctx;
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    this.analyser = analyser;
    this.running = true;
    this.loop();
  }

  /** 停止监听并释放设备（离开语音模式必须调用，否则麦克风指示灯常亮） */
  stop(): void {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.stopRecording(false);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.audioContext?.close().catch(() => undefined);
    this.audioContext = null;
    this.analyser = null;
    this.speaking = false;
  }

  /**
   * 调整起始说话门限。
   *
   * 助手正在出声时扬声器会串进麦克风（即使开了回声消除），
   * 这时把门限抬高，避免把自己的声音当成用户插话。
   *
   * @param value - RMS 门限（0-1）
   */
  setStartThreshold(value: number): void {
    this.options.startThreshold = value;
  }

  /** 当前是否正在录一段话（UI 用来区分"待机"和"正在听你说"） */
  get isRecording(): boolean {
    return this.recorder?.state === 'recording';
  }

  /** 当前电平（0-1），波形组件可直接读 */
  private computeLevel(): number {
    const analyser = this.analyser;
    if (!analyser) return 0;
    const buf = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) {
      const x = (v - 128) / 128;
      sum += x * x;
    }
    return Math.min(1, Math.sqrt(sum / buf.length) * 4);
  }

  /** 每个动画帧做一次电平判断，驱动"开始录音 / 结束录音"状态机 */
  private loop = (): void => {
    if (!this.running) return;
    const now = performance.now();
    const level = this.computeLevel();
    this.options.onLevel?.(level);

    const {startThreshold, sustainThreshold, onsetMs, silenceMs, maxUtteranceMs} = this.options;

    if (!this.speaking) {
      if (level >= startThreshold) {
        if (!this.aboveSince) this.aboveSince = now;
        if (now - this.aboveSince >= onsetMs) {
          this.speaking = true;
          this.belowSince = 0;
          this.speechStartedAt = now;
          this.options.onSpeechStart?.();
          this.startRecording();
        }
      } else {
        this.aboveSince = 0;
      }
    } else {
      // 说话中：用回滞门限判断是否已经安静下来（避免一句话中间的换气被切开）
      if (level < sustainThreshold) {
        if (!this.belowSince) this.belowSince = now;
      } else {
        this.belowSince = 0;
      }
      const tooLong = now - this.speechStartedAt >= maxUtteranceMs;
      if (tooLong || (this.belowSince && now - this.belowSince >= silenceMs)) {
        this.speaking = false;
        this.aboveSince = 0;
        this.belowSince = 0;
        this.stopRecording(true);
      }
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  /** 开始一段录音（每段一个 MediaRecorder，段与段之间不复用，避免 header 只在首包的问题） */
  private startRecording(): void {
    if (!this.stream) return;
    const mimeType = pickMime();
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(this.stream, mimeType ? {mimeType} : undefined);
    } catch (err) {
      this.options.onError?.(err as Error);
      return;
    }
    this.chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.chunks.push(e.data);
    };
    recorder.onstop = () => {
      const blob = new Blob(this.chunks, {type: recorder.mimeType || mimeType || 'audio/webm'});
      this.chunks = [];
      if (blob.size > 0 && this.options.onUtterance) {
        this.options.onUtterance(blob, {durationMs: performance.now() - this.speechStartedAt});
      }
    };
    recorder.start();
    this.recorder = recorder;
  }

  /**
   * 结束一段录音。
   *
   * @param emit - 是否把这段音频交给上层（打断或关闭时为 false，直接丢弃）
   */
  private stopRecording(emit: boolean): void {
    const recorder = this.recorder;
    if (!recorder) return;
    this.recorder = null;
    if (!emit) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      this.chunks = [];
      if (recorder.state !== 'inactive') recorder.stop();
      return;
    }
    if (recorder.state !== 'inactive') recorder.stop();
  }
}

/** Blob → base64（去掉 data URL 前缀），用于走 JSON 接口上传 */
export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  // 分段拼接，避免大数组直接 apply 触发参数上限
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
