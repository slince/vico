/**
 * 音频格式的小工具。
 *
 * 浏览器 MediaRecorder 给出的 MIME 五花八门（Chrome 是 webm/opus、Safari 是 mp4/aac），
 * 而厂商大多按「容器后缀」判断格式，所以这里统一做一次归一化。
 */

/** 归一化后的容器格式 */
export type VoiceAudioFormat = 'webm' | 'ogg' | 'mp4' | 'mp3' | 'wav' | 'pcm' | 'unknown';

/**
 * MIME → 容器格式。
 *
 * 顺序有意义：`audio/webm;codecs=opus` 必须先命中 webm，不能被 opus 抢走。
 */
export function formatForMime(mime: string): VoiceAudioFormat {
  const base = mime.split(';')[0]?.trim().toLowerCase() ?? '';
  if (base.includes('webm')) return 'webm';
  if (base.includes('ogg')) return 'ogg';
  if (base.includes('wav')) return 'wav';
  if (base.includes('mpeg') || base.includes('mp3')) return 'mp3';
  if (base.includes('mp4') || base.includes('m4a') || base.includes('aac')) return 'mp4';
  if (base.includes('pcm')) return 'pcm';
  return 'unknown';
}

/** 容器格式 → 文件后缀（厂商按后缀猜格式时用） */
export function extensionForFormat(format: VoiceAudioFormat): string {
  switch (format) {
    case 'webm':
      return 'webm';
    case 'ogg':
      return 'ogg';
    case 'mp4':
      return 'm4a';
    case 'mp3':
      return 'mp3';
    case 'wav':
      return 'wav';
    case 'pcm':
      return 'pcm';
    default:
      return 'webm';
  }
}

/** 生成上传用的文件名，如 `utterance.webm` */
export function audioFilename(mime: string): string {
  return `utterance.${extensionForFormat(formatForMime(mime))}`;
}

/** MIME 里声明的编码，如 `audio/webm;codecs=opus` → `opus`；没有则 undefined */
export function codecForMime(mime: string): string | undefined {
  const match = /codecs?=([^;]+)/i.exec(mime);
  return match?.[1]?.trim().toLowerCase();
}
