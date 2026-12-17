/**
 * 语音契约层 / 火山凭证解析的单元测试。
 *
 * 放在 server 的测试树里而不是各包内部：pnpm 隔离安装下每个包没有独立的 vitest，
 * 而这几条断言验证的是「包对外承诺的形状」，从使用方视角测更贴近真实调用。
 */
import {describe, expect, it} from 'vitest';
import {
  VoiceCapabilityError,
  audioFilename,
  codecForMime,
  createVoiceRegistry,
  formatForMime,
  mergeVoiceParams,
  type VoiceProvider,
} from '@vico/voice';
import {resolveCredentials, authHeaders} from '@vico/voice-volcengine';

describe('mergeVoiceParams', () => {
  it('Agent 覆盖优先于模型默认值', () => {
    const merged = mergeVoiceParams(
      {voice_id: 'zh_female_xiaoyi', speed: 1.0, sample_rate: 24000},
      {voice_id: 'female-shaonv', speed: 1.2},
    );
    expect(merged.voice_id).toBe('female-shaonv');
    expect(merged.speed).toBe(1.2);
    // 采样率只来自模型配置
    expect(merged.sample_rate).toBe(24000);
  });

  it('剔除 undefined，避免把「没配」当成显式 null 传给厂商', () => {
    const merged = mergeVoiceParams({voice_id: 'a'}, null);
    expect(Object.keys(merged)).toEqual(['voice_id']);
  });

  it('Agent 无法覆盖采样率与格式（属于模型能力）', () => {
    const merged = mergeVoiceParams(
      {sample_rate: 16000, format: 'pcm'},
      // 故意传入这两个键，验证不会被采信
      {voice_id: 'x', ...{sample_rate: 48000, format: 'mp3'}},
    );
    expect(merged.sample_rate).toBe(16000);
    expect(merged.format).toBe('pcm');
  });
});

describe('音频格式归一化', () => {
  it('webm/opus 不会被 opus 抢走', () => {
    expect(formatForMime('audio/webm;codecs=opus')).toBe('webm');
    expect(codecForMime('audio/webm;codecs=opus')).toBe('opus');
  });

  it('Safari 的 mp4 归一到 m4a 后缀', () => {
    expect(formatForMime('audio/mp4')).toBe('mp4');
    expect(audioFilename('audio/mp4')).toBe('utterance.m4a');
  });

  it('oog 与未知类型都有稳定兜底', () => {
    expect(audioFilename('audio/ogg;codecs=opus')).toBe('utterance.ogg');
    expect(audioFilename('application/octet-stream')).toBe('utterance.webm');
  });
});

describe('createVoiceRegistry', () => {
  const fakeProvider = (id: string): VoiceProvider => ({id, modes: ['http']});

  it('未注册的厂商抛 unsupported_provider', () => {
    const registry = createVoiceRegistry();
    expect(() => registry.get('volcengine')).toThrow(VoiceCapabilityError);
    try {
      registry.get('volcengine');
    } catch (err) {
      expect((err as VoiceCapabilityError).code).toBe('unsupported_provider');
    }
  });

  it('重复注册会覆盖，便于测试替换实现', () => {
    const registry = createVoiceRegistry([fakeProvider('openai')]);
    registry.register({id: 'openai', modes: ['http', 'ws']});
    expect(registry.get('openai').modes).toEqual(['http', 'ws']);
    expect(registry.ids()).toEqual(['openai']);
  });
});

describe('火山凭证解析', () => {
  const spec = (apiKey?: string) => ({provider: 'volcengine', model: 'seed-tts-2.0', apiKey});

  it('appid:token 形式按旧版双头鉴权解析', () => {
    const creds = resolveCredentials(spec('123456:abcdefg'));
    expect(creds).toEqual({appId: '123456', accessToken: 'abcdefg'});
    expect(authHeaders(creds)).toEqual({
      'X-Api-App-Id': '123456',
      'X-Api-Access-Key': 'abcdefg',
    });
  });

  it('普通字符串按新版 API Key 单头鉴权', () => {
    const creds = resolveCredentials(spec('sk-abcdefg'));
    expect(creds).toEqual({apiKey: 'sk-abcdefg'});
    expect(authHeaders(creds)).toEqual({'X-Api-Key': 'sk-abcdefg'});
  });

  it('没有凭证时报 bad_request', () => {
    try {
      resolveCredentials(spec());
      throw new Error('应当抛错');
    } catch (err) {
      expect(err).toBeInstanceOf(VoiceCapabilityError);
      expect((err as VoiceCapabilityError).code).toBe('bad_request');
    }
  });

  it('显式覆盖优先于 api_key 约定', () => {
    const creds = resolveCredentials(spec('sk-xxx'), {appId: '1', accessToken: '2'});
    expect(creds).toEqual({appId: '1', accessToken: '2'});
  });
});
