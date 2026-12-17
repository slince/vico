/**
 * 语音模型解析 —— 把「这个 Agent 用哪套 ASR/TTS」的决策收敛到一处。
 *
 * 解析顺序（任一层命中即返回，找不到就往下走，绝不抛错）：
 *   ① Agent 指定（`agents.voice_asr_model_id` / `voice_tts_model_id`）
 *   ② 该类型的全局默认（`model_configs.is_default = 1`）
 *   ③ 返回 null，由调用方决定降级（隐藏入口 / 用浏览器 TTS）
 *
 * 之所以「静默降级」而不是抛错：管理员删掉某个模型配置是常态，
 * 而删模型不应该让已有 Agent 的语音入口直接崩掉。
 */
import {getContainer} from '../container.js';
import type {ModelConfigRow} from '../services/model/types.js';
import {
  parseAgentVoiceConfig,
  type AgentVoiceConfig,
} from '../services/agent/types.js';

/** 语音链路需要的模型类型 */
export type VoiceModelKind = 'asr' | 'tts';

/** 一次语音会话可用的解析结果 */
export interface ResolvedVoiceModel {
  /** 命中的模型配置（含 provider / base_url / 解密后的 api_key / params） */
  model: ModelConfigRow;
  /** Agent 级语音参数（音色、语速、语言）；未配置时为 null */
  agentVoice: AgentVoiceConfig | null;
  /** 最终生效的语音参数 = 模型默认值 ← Agent 覆盖 */
  params: VoiceResolvedParams;
}

/** 合并后的生效参数（模型 params 与 Agent voice_config 的并集，Agent 优先） */
export interface VoiceResolvedParams {
  /** TTS 音色 id */
  voice_id?: string;
  /** 语速倍率 */
  speed?: number;
  /** 采样率（Hz） */
  sample_rate?: number;
  /** 音频格式：pcm / mp3 / opus */
  format?: string;
  /** 识别/合成语言（BCP-47） */
  locale?: string;
  /** 情绪 / 风格 */
  style?: string;
}

/**
 * 解析某个 Agent 在语音链路上应使用的模型。
 *
 * @param kind - asr（识别）或 tts（合成）
 * @param agentId - Agent id；为空时只走全局默认
 * @returns 解析结果；完全没有可用配置时返回 null
 */
export async function resolveVoiceModel(
  kind: VoiceModelKind,
  agentId?: string,
): Promise<ResolvedVoiceModel | null> {
  const container = getContainer();
  const modelManager = container.get('modelManager');

  // ① Agent 级：读 agent 行拿模型 id 与语音参数
  let agentVoice: AgentVoiceConfig | null = null;
  let agentModelId: string | null = null;
  if (agentId) {
    const agent = await container.get('agentManager').getById(agentId);
    agentVoice = agent ? parseAgentVoiceConfig(agent.voice_config) : null;
    agentModelId = (kind === 'asr' ? agent?.voice_asr_model_id : agent?.voice_tts_model_id) ?? null;
  }

  // ② Agent 指定命中（并校验类型，避免 asr 槽位指向一个 tts 模型）
  if (agentModelId) {
    const hit = await modelManager.getById(agentModelId);
    if (hit && hit.model_type === kind) {
      return {model: hit, agentVoice, params: mergeParams(hit, agentVoice)};
    }
  }

  // ③ 全局默认
  const fallback = await modelManager.getDefaultByType(kind);
  if (fallback) {
    return {model: fallback, agentVoice, params: mergeParams(fallback, agentVoice)};
  }

  return null;
}

/**
 * 合并模型参数与 Agent 语音参数（Agent 覆盖模型默认）。
 *
 * @param model - 命中的模型配置
 * @param agentVoice - Agent 级语音参数
 * @returns 语音链路可直接使用的扁平参数
 */
function mergeParams(model: ModelConfigRow, agentVoice: AgentVoiceConfig | null): VoiceResolvedParams {
  const fromModel = (model.params ?? {}) as VoiceResolvedParams;
  const fromAgent = agentVoice ?? {};
  const merged: VoiceResolvedParams = {
    voice_id: fromAgent.voice_id ?? fromModel.voice_id,
    speed: fromAgent.speed ?? fromModel.speed,
    locale: fromAgent.locale ?? fromModel.locale,
    style: fromAgent.style ?? fromModel.style,
    sample_rate: fromModel.sample_rate,
    format: fromModel.format,
  };
  // 去掉 undefined，避免下游把 undefined 当成显式 null 传给供应商
  return Object.fromEntries(
    Object.entries(merged).filter(([, v]) => v !== undefined),
  ) as VoiceResolvedParams;
}

/**
 * Agent 是否开启了语音入口。
 *
 * 默认关闭：老 Agent 不因为升级突然多出一个麦克风按钮。
 *
 * @param agentId - Agent id
 * @returns 开启且 ASR/TTS 都可用时为 true
 */
export async function isVoiceEnabledForAgent(agentId: string): Promise<boolean> {
  const agent = await getContainer().get('agentManager').getById(agentId);
  if (!agent) return false;
  const voice = parseAgentVoiceConfig(agent.voice_config);
  if (voice?.enabled !== true) return false;
  const [asr, tts] = await Promise.all([
    resolveVoiceModel('asr', agentId),
    resolveVoiceModel('tts', agentId),
  ]);
  return asr !== null && tts !== null;
}
