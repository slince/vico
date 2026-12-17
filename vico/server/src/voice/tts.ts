/**
 * 语音合成（TTS）适配层。
 *
 * 目标：把「一句助手回复的文字」换成可以直接播放的音频。
 * 支持两种形态：
 *   - OpenAI 兼容：`POST {base}/audio/speech`，返回音频二进制（mp3 等）
 *   - MiniMax：`POST {base}/t2a_v2`，返回 JSON（audio 为 hex）
 *
 * 火山豆包语音合成走 `wss://openspeech.bytedance.com/api/v3/tts/bidirection`
 * 的双向流式私有协议，当前版本不实现，直接抛错让前端降级到浏览器 speechSynthesis。
 */
import type {ModelConfigRow} from '../services/model/types.js';
import type {VoiceResolvedParams} from './model-resolver.js';
import {VoiceCapabilityError} from './asr.js';

/** 合成结果 */
export interface TtsResult {
  /** 音频字节 */
  buffer: Buffer;
  /** 音频 MIME 类型 */
  mime: string;
  /** 合成耗时（毫秒） */
  durationMs: number;
}

/**
 * 合成一段文本。
 *
 * @param model - 解析出的 TTS 模型配置
 * @param params - 合并后的语音参数（voice_id / speed / sample_rate）
 * @param text - 待合成文本（调用方负责按句切分，避免单次过长）
 * @returns 音频字节
 * @throws {VoiceCapabilityError} 供应商不支持或上游报错
 */
export async function synthesize(
  model: ModelConfigRow,
  params: VoiceResolvedParams,
  text: string,
): Promise<TtsResult> {
  const trimmed = text.trim();
  if (!trimmed) throw new VoiceCapabilityError('待合成文本为空', 'bad_request');

  if (model.provider === 'volcengine') {
    throw new VoiceCapabilityError(
      '火山豆包语音合成使用 openspeech 双向流式协议，当前版本尚未接入；请改用 MiniMax 或 OpenAI 兼容的合成模型',
      'unsupported_provider',
    );
  }

  const base = (model.base_url || '').replace(/\/+$/, '');
  if (!base) throw new VoiceCapabilityError('语音合成模型缺少 Base URL', 'bad_request');

  if (model.provider === 'minimax') {
    return synthesizeMinimax(model, params, trimmed, base);
  }
  return synthesizeOpenAiCompatible(model, params, trimmed, base);
}

/** OpenAI 兼容 `/audio/speech`：直接返回音频二进制 */
async function synthesizeOpenAiCompatible(
  model: ModelConfigRow,
  params: VoiceResolvedParams,
  text: string,
  base: string,
): Promise<TtsResult> {
  const started = Date.now();
  const payload: Record<string, unknown> = {
    model: model.model_name,
    input: text,
    voice: params.voice_id ?? 'alloy',
    response_format: 'mp3',
  };
  if (params.speed != null) payload.speed = params.speed;

  let res: Response;
  try {
    res = await fetch(`${base}/audio/speech`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${model.api_key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    throw new VoiceCapabilityError(`语音合成请求失败：${(err as Error).message}`, 'upstream_error');
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new VoiceCapabilityError(
      `语音合成失败（${res.status}）：${detail.slice(0, 300)}`,
      'upstream_error',
    );
  }

  const arrayBuffer = await res.arrayBuffer();
  return {
    buffer: Buffer.from(arrayBuffer),
    mime: res.headers.get('content-type') || 'audio/mpeg',
    durationMs: Date.now() - started,
  };
}

/** MiniMax T2A v2：返回 JSON，audio 字段是 hex 编码的音频 */
async function synthesizeMinimax(
  model: ModelConfigRow,
  params: VoiceResolvedParams,
  text: string,
  base: string,
): Promise<TtsResult> {
  const started = Date.now();
  const payload = {
    model: model.model_name,
    text,
    stream: false,
    voice_setting: {
      voice_id: params.voice_id ?? 'female-shaonv',
      speed: params.speed ?? 1.0,
      vol: 1.0,
      pitch: 0,
    },
    audio_setting: {
      sample_rate: params.sample_rate ?? 32000,
      bitrate: 128000,
      format: 'mp3',
      channel: 1,
    },
  };

  let res: Response;
  try {
    res = await fetch(`${base}/t2a_v2`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${model.api_key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    throw new VoiceCapabilityError(`语音合成请求失败：${(err as Error).message}`, 'upstream_error');
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new VoiceCapabilityError(
      `语音合成失败（${res.status}）：${detail.slice(0, 300)}`,
      'upstream_error',
    );
  }

  const body = (await res.json()) as {
    data?: {audio?: string};
    base_resp?: {status_code?: number; status_msg?: string};
  };
  // MiniMax 用 base_resp.status_code 表达业务错误（HTTP 仍是 200）
  const statusCode = body.base_resp?.status_code;
  if (statusCode != null && statusCode !== 0) {
    throw new VoiceCapabilityError(
      `语音合成失败（${statusCode}）：${body.base_resp?.status_msg ?? '未知错误'}`,
      'upstream_error',
    );
  }
  const hex = body.data?.audio;
  if (!hex) throw new VoiceCapabilityError('语音合成返回空音频', 'upstream_error');

  return {
    buffer: Buffer.from(hex, 'hex'),
    mime: 'audio/mpeg',
    durationMs: Date.now() - started,
  };
}
