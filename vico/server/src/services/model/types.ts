/** 模型类型专属参数（JSON 存储，已解析为对象） */
export type ModelParams = Record<string, unknown>;

/** 模型配置表行类型 */
export interface ModelConfigRow {
  id: string;
  provider: string;
  model_name: string;
  api_key: string;
  base_url?: string;
  /** 模型类型：chat / embedding / rerank / vllm / asr / tts */
  model_type: string;
  is_default: number;
  /** 上下文窗口（token），可空；未设置时沿用全局默认 */
  context_window: number | null;
  /** 单次回复最大输出 tokens，可空 */
  max_output_tokens: number | null;
  /**
   * 类型专属参数，DB 中以 JSON 字符串存储，读写时自动转换。
   *
   * - ASR：`{ locale?: string }`
   * - TTS：`{ voice_id?: string, speed?: number, sample_rate?: number, format?: string, voices?: string[] }`
   * - chat / embedding / rerank：恒为 null
   */
  params: ModelParams | null;
  created_at: number;
}
