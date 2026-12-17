/**
 * 厂商实现注册表。
 *
 * 期望的用法：server 启动时把「装了哪些包」显式注册进来，
 * 而不是靠 provider 字符串 + if/else 硬编码。好处是：
 *   - 删掉某个厂商包，编译期就能发现（import 不存在）；
 *   - 想加厂商，只要实现 VoiceProvider 再 register 一行；
 *   - 单元测试可以塞一个假 provider，不碰网络。
 */
import { VoiceCapabilityError } from './errors.js';
import type { VoiceProvider } from './types.js';

export interface VoiceRegistry {
  /** 注册（同一个 id 再次注册会覆盖，便于测试替换） */
  register(provider: VoiceProvider): void;
  /** 按 provider id 取实现，取不到抛 `unsupported_provider` */
  get(providerId: string): VoiceProvider;
  /** 是否有该厂商的实现 */
  has(providerId: string): boolean;
  /** 已注册的厂商 id 列表（按注册顺序） */
  ids(): string[];
}

/**
 * 创建注册表。
 *
 * @param providers - 初始实现，可选
 */
export function createVoiceRegistry(providers: readonly VoiceProvider[] = []): VoiceRegistry {
  const map = new Map<string, VoiceProvider>();
  for (const provider of providers) map.set(provider.id, provider);

  return {
    register(provider) {
      map.set(provider.id, provider);
    },
    get(providerId) {
      const hit = map.get(providerId);
      if (!hit) {
        throw new VoiceCapabilityError(
          `语音厂商「${providerId}」尚未接入：请安装对应的 @vico/voice-* 包并注册`,
          'unsupported_provider',
        );
      }
      return hit;
    },
    has(providerId) {
      return map.has(providerId);
    },
    ids() {
      return [...map.keys()];
    },
  };
}
