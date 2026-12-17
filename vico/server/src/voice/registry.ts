/**
 * 服务端语音注册表。
 *
 * 这里决定「装了哪些厂商」：三个实现包各自独立，删掉任意一个都不会影响其它包编译，
 * 但必须同步删掉这里的一行注册。换/加厂商只改这个文件。
 *
 * 为什么装配放在 server 而不是做成「自动扫描」：
 * 显式 import 能在编译期发现「包没装」，也避免运行期靠字符串反射猜实现。
 */
import {createVoiceRegistry, type VoiceRegistry} from '@vico/voice';
import {createOpenAiVoice} from '@vico/voice-openai';
import {createMinimaxVoice} from '@vico/voice-minimax';
import {createVolcengineVoice} from '@vico/voice-volcengine';

/**
 * 创建全局注册表。
 *
 * 目前的装配策略：
 *   - `openai`：任何 OpenAI 兼容端点（含大量中转），ASR + TTS
 *   - `minimax`：T2A v2 合成
 *   - `volcengine`：HTTP 单向流式 + WS 实时识别
 *
 * 火山默认走 HTTP 合成：一句一请求已经够快，WS 双向留给需要「边说边改文本」的场景，
 * 想切换只需把 ttsMode 改成 'ws'（音色 ID 必须配在 Agent 或模型 params 里）。
 */
export function createServerVoiceRegistry(): VoiceRegistry {
  return createVoiceRegistry([
    createOpenAiVoice(),
    createMinimaxVoice(),
    createVolcengineVoice({ttsMode: 'http'}),
  ]);
}

/** 单例：路由层直接用，避免每次请求重建注册表 */
let cached: VoiceRegistry | null = null;

export function getVoiceRegistry(): VoiceRegistry {
  if (!cached) cached = createServerVoiceRegistry();
  return cached;
}
