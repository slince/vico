/**
 * TTS 播放队列。
 *
 * 助手回复是流式的：句子一边生成、音频一边合成、前一句一边播。
 * 这里负责「按顺序播放 + 随时打断」：
 *   - enqueue 只负责入队，内部串行合成与播放；
 *   - stop 立刻停止当前音频并清空队列（barge-in 用），同时让在途请求的结果直接丢弃。
 */

/** 播放器对外暴露的状态 */
export interface TtsPlayerOptions {
  /** 把一句文本合成成音频（失败请抛错，播放器会回调 onError 并继续下一句） */
  synthesize: (text: string) => Promise<Blob>;
  /** 播放状态变化（true=正在出声），UI 用它切光球动画 */
  onSpeakingChange?: (speaking: boolean) => void;
  /** 单句合成/播放失败 */
  onError?: (err: Error) => void;
}

/**
 * 串行语音播放器。
 *
 * 每调用一次 `stop()` 会让 `generation` 自增：所有在途的合成与播放回调
 * 都会因为 generation 不匹配而自行退出，因此不需要维护复杂的取消链路。
 */
export class TtsPlayer {
  private readonly options: TtsPlayerOptions;
  /** 待合成/待播放的句子队列 */
  private queue: string[] = [];
  /** 当前播放的音频与对象 URL，便于 stop 时释放 */
  private audio: HTMLAudioElement | null = null;
  private currentUrl: string | null = null;
  /** 是否正在跑消费循环 */
  private draining = false;
  /** 打断代数：每次 stop 自增，旧循环据此退出 */
  private generation = 0;
  private speaking = false;

  constructor(options: TtsPlayerOptions) {
    this.options = options;
  }

  /** 当前是否正在出声 */
  get isSpeaking(): boolean {
    return this.speaking;
  }

  /** 队列里还有多少句没念（含正在合成的） */
  get pendingCount(): number {
    return this.queue.length;
  }

  /**
   * 入队一句。
   *
   * @param text - 已经切好的句子（调用方负责切分）
   */
  enqueue(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.queue.push(trimmed);
    void this.drain();
  }

  /** 清空队列并立刻停止出声（打断） */
  stop(): void {
    this.generation += 1;
    this.queue = [];
    this.draining = false;
    this.stopAudio();
  }

  /** 停止并释放当前音频元素 */
  private stopAudio(): void {
    const audio = this.audio;
    this.audio = null;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.src = '';
    }
    if (this.currentUrl) {
      URL.revokeObjectURL(this.currentUrl);
      this.currentUrl = null;
    }
    this.setSpeaking(false);
  }

  /** 更新出声状态，避免重复回调 */
  private setSpeaking(next: boolean): void {
    if (this.speaking === next) return;
    this.speaking = next;
    this.options.onSpeakingChange?.(next);
  }

  /** 消费队列：一次只跑一个循环（draining 做互斥） */
  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    const generation = this.generation;

    while (this.queue.length > 0 && generation === this.generation) {
      const sentence = this.queue.shift();
      if (!sentence) continue;

      let blob: Blob;
      try {
        blob = await this.options.synthesize(sentence);
      } catch (err) {
        this.options.onError?.(err as Error);
        continue;
      }
      // 合成期间被叫停：这段音频直接丢弃，不要补播
      if (generation !== this.generation) return;

      const url = URL.createObjectURL(blob);
      this.currentUrl = url;
      const audio = new Audio(url);
      this.audio = audio;

      try {
        await this.playOne(audio, generation);
      } finally {
        if (this.currentUrl === url) {
          URL.revokeObjectURL(url);
          this.currentUrl = null;
        }
      }
    }

    if (generation === this.generation) {
      this.draining = false;
      this.setSpeaking(false);
    }
  }

  /** 播放单个音频，直到播完 / 出错 / 被打断 */
  private playOne(audio: HTMLAudioElement, generation: number): Promise<void> {
    return new Promise((resolve, reject) => {
      audio.onended = () => {
        this.audio = null;
        // 一句播完但队列还有内容时，保持 speaking 状态，避免光球闪一下
        if (this.queue.length === 0) this.setSpeaking(false);
        resolve();
      };
      audio.onerror = () => {
        this.audio = null;
        this.setSpeaking(false);
        reject(new Error('音频播放失败'));
      };
      audio.onplay = () => this.setSpeaking(true);

      // 打断时 generation 变化：停止播放并静默退出
      const checkStop = () => {
        if (generation !== this.generation) {
          audio.onended = null;
          audio.onerror = null;
          audio.pause();
          resolve();
        }
      };
      audio.onpause = checkStop;

      // 自动播放策略：语音模式由用户点击进入，已获得手势授权，一般不会被拦截
      audio.play().catch((err: Error) => {
        this.setSpeaking(false);
        reject(err);
      });
    });
  }
}
