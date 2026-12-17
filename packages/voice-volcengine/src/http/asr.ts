/**
 * 火山语音识别 —— HTTP 极速版。
 *
 * `POST /api/v3/auc/bigmodel/recognize/flash`：一次请求、同步返回完整文本，不用轮询。
 * 代价是只吃「容器文件」（wav / mp3 / ogg / m4a …），
 * 浏览器 Chrome 默认产出的 webm/opus 不在其支持列表里 —— 这种情况必须走 WS 实时识别，
 * 或者前端改成 ogg/opus 录制，所以这里会明确报 `bad_request` 而不是硬发。
 */
import {randomUUID} from 'node:crypto';
import {
  VoiceCapabilityError,
  formatForMime,
  type AsrResult,
  type TranscribeRequest,
  type VoiceAudioFormat,
} from '@vico/voice';
import {
  authHeaders,
  paramString,
  resolveCredentials,
  type VolcCredentialOverrides,
} from '../credentials.js';

export const VOLC_ASR_HTTP_ENDPOINT = 'https://openspeech.bytedance.com';
export const VOLC_ASR_HTTP_PATH = '/api/v3/auc/bigmodel/recognize/flash';
export const VOLC_ASR_RESOURCE_ID = 'volc.bigasr.auc_turbo';

/** 极速版接口直接支持的容器 */
const FLASH_FORMAT: Partial<Record<VoiceAudioFormat, string>> = {
  wav: 'wav',
  mp3: 'mp3',
  ogg: 'ogg',
  // 浏览器 Safari 给的是 mp4/m4a 容器
  mp4: 'm4a',
};

export interface VolcAsrHttpOptions extends VolcCredentialOverrides {
  endpoint?: string;
  path?: string;
  resourceId?: string;
  timeoutMs?: number;
}

/** 响应里的结果字段（两代文档结构略有差异，都兜住） */
interface FlashResponse {
  result?: {text?: string};
  body?: {result?: {text?: string}};
}

/**
 * 识别一段音频。
 *
 * @throws {VoiceCapabilityError} 缺凭证 / 容器不支持 / 上游报错 / 结果为空
 */
export async function transcribeViaHttp(
  request: TranscribeRequest,
  options: VolcAsrHttpOptions = {},
): Promise<AsrResult> {
  const started = Date.now();
  const credentials = resolveCredentials(request.model, options);

  const format = formatForMime(request.audio.mime);
  const upstreamFormat = FLASH_FORMAT[format];
  if (!upstreamFormat) {
    throw new VoiceCapabilityError(
      `火山极速版识别不支持 ${format} 容器：请改用 audio/ogg 录制，或把该 Agent 的识别模型换成 OpenAI 兼容接口`,
      'bad_request',
    );
  }

  const endpoint = paramString(request.model, 'endpoint', options.endpoint ?? VOLC_ASR_HTTP_ENDPOINT);
  const path = options.path ?? VOLC_ASR_HTTP_PATH;
  const resourceId =
    paramString(request.model, 'resource_id', options.resourceId ?? VOLC_ASR_RESOURCE_ID) ??
    VOLC_ASR_RESOURCE_ID;

  const body = {
    user: {uid: 'vico'},
    audio: {
      data: Buffer.from(request.audio.buffer).toString('base64'),
      format: upstreamFormat,
    },
    request: {
      model_name: 'bigmodel',
      enable_itn: true,
      enable_punc: true,
      // 语种：不传时由模型自动判断（中英 + 主要方言）
      ...(request.params.locale ? {language: request.params.locale} : {}),
    },
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 60_000);

  let res: Response;
  try {
    res = await fetch(`${endpoint!.replace(/\/+$/, '')}${path}`, {
      method: 'POST',
      headers: {
        ...authHeaders(credentials),
        'X-Api-Resource-Id': resourceId,
        'X-Api-Request-Id': randomUUID(),
        'X-Api-Sequence': '-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    throw new VoiceCapabilityError(`火山语音识别请求失败：${(err as Error).message}`, 'upstream_error');
  } finally {
    clearTimeout(timer);
  }

  // 火山把业务状态放在 header 里：20000000 才是成功
  const statusCode = res.headers.get('x-api-status-code');
  const apiMessage = res.headers.get('x-api-message');
  if (!res.ok || (statusCode && statusCode !== '20000000')) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    throw new VoiceCapabilityError(
      `火山语音识别失败（${statusCode ?? res.status} ${apiMessage ?? ''}）：${detail}`,
      'upstream_error',
    );
  }

  const payload = (await res.json()) as FlashResponse;
  const text = (payload.result?.text ?? payload.body?.result?.text ?? '').trim();
  if (!text) throw new VoiceCapabilityError('火山语音识别结果为空', 'bad_request');

  return {text, durationMs: Date.now() - started};
}
