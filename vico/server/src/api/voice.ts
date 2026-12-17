/**
 * 语音链路 HTTP 接口。
 *
 * 设计取舍：语音只做「耳朵和嘴」，对话本身仍走 `POST /api/v1/chat` 的 run 链路。
 * 因此这里只有三个接口：
 *   - GET  /api/v1/voice/config    前端决定是否显示语音入口、当前用哪套模型
 *   - POST /api/v1/voice/transcribe 一段音频 → 文字（ASR）
 *   - POST /api/v1/voice/speech     一段文字 → 音频（TTS）
 *
 * 厂商实现全部下沉到 `@vico/voice-*`，本文件只做三件事：
 * 鉴权、把 ModelConfigRow 翻成 VoiceModelSpec、把 VoiceCapabilityError 翻成状态码。
 */
import {Hono} from 'hono';
import {audioFilename, isVoiceCapabilityError, type VoiceCapabilityError} from '@vico/voice';
import type {Variables} from '../index.js';
import {getAuthContext} from './helpers.js';
import {isVoiceEnabledForAgent, resolveVoiceModel} from '../voice/model-resolver.js';
import {getVoiceRegistry} from '../voice/registry.js';

/** 单次上传音频的上限（base64 前），约 8MB，足够 60 秒 opus/webm */
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

/** 单次合成文本上限，避免一次请求塞进整篇长文 */
const MAX_TTS_CHARS = 600;

/** 把能力错误翻译成 HTTP 状态码：不支持 → 501，参数问题 → 400，其它 → 502 */
function statusFor(err: VoiceCapabilityError): 400 | 501 | 502 {
  if (err.code === 'unsupported_provider' || err.code === 'unsupported_mode') return 501;
  if (err.code === 'bad_request') return 400;
  return 502;
}

export function voiceRoutes(app: Hono<{ Variables: Variables }>) {
  /**
   * 语音入口配置。
   *
   * 前端据此决定：是否显示麦克风按钮、显示哪种降级提示、识别语言默认值。
   * 不下发任何密钥，只给 provider / model 名称。
   */
  app.get('/api/v1/voice/config', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const agentId = c.req.query('agentId') || undefined;
    const [asr, tts] = await Promise.all([
      resolveVoiceModel('asr', agentId),
      resolveVoiceModel('tts', agentId),
    ]);
    // Agent 页严格按该 Agent 的开关；通用 /chat 页拿不到当前 Agent（composer 可临时切 Agent），
    // 只要有全局默认的 ASR + TTS 就先放行，避免用户配好了模型却看不到入口。
    const enabled = agentId
      ? await isVoiceEnabledForAgent(agentId)
      : asr != null && tts != null;

    const registry = getVoiceRegistry();
    const ttsCapable =
      tts != null &&
      registry.has(tts.spec.provider) &&
      typeof registry.get(tts.spec.provider).synthesize === 'function';

    return c.json({
      /** Agent 是否开启了语音对话（且 ASR/TTS 都解析到模型） */
      enabled,
      /** ASR 是否可用（未开启语音时前端用它显示「去配置模型」提示） */
      asrAvailable: asr != null,
      /** TTS 是否可用 */
      ttsAvailable: tts != null,
      asr: asr ? {provider: asr.model.provider, model: asr.model.model_name} : null,
      tts: tts ? {provider: tts.model.provider, model: tts.model.model_name} : null,
      /** 识别语言默认值，前端用于展示与 speechSynthesis 兜底 */
      locale: asr?.params.locale ?? tts?.params.locale ?? 'zh-CN',
      /** 当前生效音色（Agent 覆盖后的结果），仅用于界面显示 */
      voiceId: tts?.params.voice_id ?? null,
      /**
       * 合成能力是否缺失：厂商没装对应实现（或该厂商还不支持合成）时为 true，
       * 前端据此直接用浏览器 speechSynthesis 兜底。
       */
      ttsProtocolLimited: !ttsCapable,
    });
  });

  /**
   * 语音识别：音频 → 文字。
   *
   * 请求体：`{ agentId?, audio: base64, mime: string }`
   * 音频用 base64 而不是 multipart：前端只有一段 Blob，base64 少一层解析，
   * 且和项目里其它 JSON 接口风格一致（限流与鉴权都在同一层）。
   */
  app.post('/api/v1/voice/transcribe', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const body = (await c.req.json()) as {
      agentId?: string;
      audio?: string;
      mime?: string;
    };
    if (!body.audio) return c.json({error: 'audio is required'}, 400);

    const mime = body.mime || 'audio/webm';
    const buffer = Buffer.from(body.audio, 'base64');
    if (buffer.byteLength === 0) return c.json({error: 'audio is empty'}, 400);
    if (buffer.byteLength > MAX_AUDIO_BYTES) {
      return c.json({error: 'audio is too large'}, 413);
    }

    const resolved = await resolveVoiceModel('asr', body.agentId);
    if (!resolved) {
      return c.json({error: 'no ASR model configured', code: 'no_model'}, 400);
    }

    try {
      const provider = getVoiceRegistry().get(resolved.spec.provider);
      if (!provider.transcribe) {
        return c.json(
          {error: `语音厂商「${provider.id}」未实现识别能力`, code: 'unsupported_mode'},
          501,
        );
      }
      const result = await provider.transcribe({
        model: resolved.spec,
        params: resolved.params,
        audio: {buffer, mime, filename: audioFilename(mime)},
      });
      return c.json(result);
    } catch (err) {
      if (isVoiceCapabilityError(err)) {
        return c.json({error: err.message, code: err.code}, statusFor(err));
      }
      throw err;
    }
  });

  /**
   * 语音合成：文字 → 音频。
   *
   * 请求体：`{ agentId?, text: string }`
   * 响应：音频二进制（audio/mpeg 等），前端直接 `Blob` + `Audio` 播放。
   * 分句由前端负责，一次请求只发一句，这样首包更快、也方便打断。
   */
  app.post('/api/v1/voice/speech', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const body = (await c.req.json()) as {agentId?: string; text?: string};
    const text = (body.text ?? '').trim();
    if (!text) return c.json({error: 'text is required'}, 400);
    if (text.length > MAX_TTS_CHARS) {
      return c.json({error: `text exceeds ${MAX_TTS_CHARS} chars`}, 400);
    }

    const resolved = await resolveVoiceModel('tts', body.agentId);
    if (!resolved) {
      return c.json({error: 'no TTS model configured', code: 'no_model'}, 400);
    }

    try {
      const provider = getVoiceRegistry().get(resolved.spec.provider);
      if (!provider.synthesize) {
        return c.json(
          {error: `语音厂商「${provider.id}」未实现合成能力`, code: 'unsupported_mode'},
          501,
        );
      }
      const result = await provider.synthesize({
        model: resolved.spec,
        params: resolved.params,
        text,
      });
      return new Response(new Uint8Array(result.buffer), {
        headers: {
          'Content-Type': result.mime,
          'Content-Length': String(result.buffer.byteLength),
          // 合成延迟信息便于前端观测，不参与缓存
          'x-tts-duration-ms': String(result.durationMs),
          'Cache-Control': 'no-store',
        },
      });
    } catch (err) {
      if (isVoiceCapabilityError(err)) {
        return c.json({error: err.message, code: err.code}, statusFor(err));
      }
      throw err;
    }
  });
}
