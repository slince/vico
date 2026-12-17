/**
 * 语音参数合并。
 *
 * 优先级：Agent 覆盖 > 模型默认（`model_configs.params`）。
 * 合并后把 undefined 全部剔除，避免下游把「没配」当成「显式设为 null」传给厂商。
 */
import type { VoiceAgentOverrides, VoiceResolvedParams } from './types.js';


/**
 * 合并模型参数与 Agent 语音参数。
 *
 * @param modelParams - `model_configs.params`（DB 里是 JSON，这里已是对象）
 * @param agentVoice - Agent 级覆盖项，可为空
 * @returns 可直接交给厂商实现的扁平参数
 */
export function mergeVoiceParams(
  modelParams: unknown,
  agentVoice: VoiceAgentOverrides | null | undefined,
): VoiceResolvedParams {
  const fromModel = (modelParams ?? {}) as VoiceResolvedParams;
  const fromAgent = (agentVoice ?? {}) as VoiceAgentOverrides;

  const merged: VoiceResolvedParams = {
    voice_id: fromAgent.voice_id ?? fromModel.voice_id,
    speed: fromAgent.speed ?? fromModel.speed,
    locale: fromAgent.locale ?? fromModel.locale,
    style: fromAgent.style ?? fromModel.style,
  };

  // 采样率 / 格式属于「模型能力」而不是「用户偏好」，只从模型配置取
  if (fromModel.sample_rate !== undefined) merged.sample_rate = fromModel.sample_rate;
  if (fromModel.format !== undefined) merged.format = fromModel.format;

  return Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  ) as VoiceResolvedParams;
}
