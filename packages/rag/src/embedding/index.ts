// @vico/rag — Embedder barrel export + factory

import { OpenAIEmbedder } from './openai.js';
import type { Embedder } from '../types/embedder.js';

/** openai 提供方配置 */
interface OpenAIProviderConfig {
  provider: 'openai';
  model?: string;
  baseUrl?: string;
  apiKey?: string;
}

/** 对象形式的嵌入器配置，按 provider 判别 */
export type EmbedderConfig = OpenAIProviderConfig;

/**
 * 嵌入器工厂 — 从配置创建 Embedder 实例。
 *
 * 支持字符串：
 * - "openai/<model>" — OpenAI API（缺省 provider 时可直接写模型名，如 "text-embedding-3-small"）
 *
 * 支持对象（按 provider 分层）：
 * - { provider: "openai", model?, baseUrl?, apiKey? }
 *
 * 本地 ONNX 嵌入（原 "fastembed" 提供方）已下线：它把 @huggingface/transformers +
 * onnxruntime-node（约 200MB 原生包）带进整条依赖链，而默认配置走的是 openai 嵌入。
 * 需要本地推理时请单独起一个嵌入服务，用 openai 兼容协议接回来。
 *
 * @param config - 嵌入器配置字符串或对象
 * @returns Embedder 实例（无法解析时抛出）
 */
export function createEmbedder(config: string | EmbedderConfig): Embedder {
  // string 形式：按 "provider/model" 解析（缺省 provider 时默认 openai）
  if (typeof config === 'string') {
    const slash = config.indexOf('/');
    const provider = slash === -1 ? 'openai' : config.slice(0, slash);
    const model = slash === -1 ? config : config.slice(slash + 1);
    if (provider !== 'openai') {
      throw new Error(
        `Unsupported embedder provider: "${provider}"（本地 fastembed 已下线，请使用 "openai/<model>" 或起一个 OpenAI 兼容的嵌入服务）`,
      );
    }
    return new OpenAIEmbedder({ model });
  }

  // object 形式，按 provider 判别
  if (config.provider === 'openai') {
    return new OpenAIEmbedder({
      model: config.model,
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
    });
  }

  // 运行时兜底：provider 来自 YAML 无静态类型，可能是不支持的字符串
  throw new Error(`Unsupported embedder provider: "${(config as { provider: string }).provider}"`);
}

export { OpenAIEmbedder, type OpenAIEmbedderOptions } from './openai.js';
