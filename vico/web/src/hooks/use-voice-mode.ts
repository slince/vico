/**
 * 语音对话模式 —— 把「麦克风 / ASR / 现有对话链路 / TTS」串成一个可用的开关。
 *
 * 核心设计：语音只负责"耳朵和嘴"，对话本身完全复用现有 run 链路。
 *   1. 用户说话 → 本地 VAD 切出一段音频 → `POST /api/v1/voice/transcribe` 拿文字；
 *   2. 文字当作普通用户消息发出去（和打字发送走同一条路，服务端照常落库）；
 *   3. 助手回复的增量文本按句切开 → `POST /api/v1/voice/speech` → 顺序播放；
 *   4. 用户在助手说话时开口 → 立刻停止播放，并取消当前 run（真打断）。
 *
 * 因为第 2 步走的是标准消息，会话里的文字留痕天然成立，不需要语音层另存一份记录。
 */
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useAui, useAuiState} from '@assistant-ui/react';

import {api} from '@/api/client';
import {UtteranceRecorder, blobToBase64} from '@/lib/voice/audio-capture';
import {createSentenceSplitter, type SentenceSplitter} from '@/lib/voice/sentence-splitter';
import {TtsPlayer} from '@/lib/voice/tts-player';

/** 语音模式的对外状态 */
export type VoiceModeStatus = 'idle' | 'listening' | 'thinking' | 'speaking' | 'error';

/** `/api/v1/voice/config` 的返回结构 */
export interface VoiceConfigResponse {
  enabled: boolean;
  asrAvailable: boolean;
  ttsAvailable: boolean;
  asr: {provider: string; model: string} | null;
  tts: {provider: string; model: string} | null;
  locale: string;
  voiceId: string | null;
  /** 供应商协议暂不支持（如火山 openspeech），前端据此提示或退回浏览器合成 */
  ttsProtocolLimited: boolean;
}

/** 识别接口返回 */
interface TranscribeResponse {
  text: string;
  durationMs: number;
}

export interface UseVoiceModeOptions {
  /** 当前 Agent id；为空时使用全局默认语音模型 */
  agentId?: string;
  /** 关闭语音模式时清理麦克风与播放队列 */
  enabled?: boolean;
}

export interface UseVoiceModeResult {
  /** 语音模式是否处于开启状态（麦克风占用中） */
  active: boolean;
  status: VoiceModeStatus;
  /** 实时电平（0-1），驱动光球 */
  level: number;
  /** 最近一次识别的文字（界面回显"你刚才说"） */
  lastUserText: string;
  /** 正在念的那句（界面回显"助手正在说"） */
  speakingText: string;
  /** 错误提示（权限被拒、模型没配、合成失败等） */
  error: string | null;
  /** 语音配置（是否可用、用的哪个模型） */
  config: VoiceConfigResponse | null;
  /** 进入语音模式（请求麦克风） */
  start: () => Promise<void>;
  /** 退出语音模式 */
  stop: () => void;
  /** 手动重试：清掉错误 */
  clearError: () => void;
}

/** 从消息内容里抽取纯文本（跳过 reasoning / 工具等非正文片段） */
function extractText(content: readonly unknown[]): string {
  let text = '';
  for (const part of content) {
    if (
      part &&
      typeof part === 'object' &&
      (part as {type?: string}).type === 'text' &&
      typeof (part as {text?: string}).text === 'string'
    ) {
      text += (part as {text: string}).text;
    }
  }
  return text;
}

/**
 * 语音对话模式 hook。
 *
 * 必须放在 `AssistantRuntimeProvider` 内使用（依赖 `useAui` / `useAuiState`）。
 */
export function useVoiceMode(options: UseVoiceModeOptions = {}): UseVoiceModeResult {
  const {agentId, enabled = true} = options;
  const aui = useAui();

  const [active, setActive] = useState(false);
  const [status, setStatus] = useState<VoiceModeStatus>('idle');
  const [level, setLevel] = useState(0);
  const [lastUserText, setLastUserText] = useState('');
  const [speakingText, setSpeakingText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [config, setConfig] = useState<VoiceConfigResponse | null>(null);

  const recorderRef = useRef<UtteranceRecorder | null>(null);
  const playerRef = useRef<TtsPlayer | null>(null);
  const splitterRef = useRef<SentenceSplitter>(createSentenceSplitter());
  /** 本轮已送去合成的字符数（按消息累计文本做增量） */
  const spokenCharsRef = useRef(0);
  /** 当前 run 的 id，用于打断时通知服务端取消 */
  const runIdRef = useRef<string | null>(null);
  /** 正在识别中：避免一段话没识别完又来一段 */
  const transcribingRef = useRef(false);
  /** 这段时间内忽略"用户开口"（刚发出去的一句，尾部余音还在门限之上） */
  const ignoreSpeechUntilRef = useRef(0);
  /** status 的实时镜像，供事件回调读取（回调里拿不到最新 state） */
  const statusRef = useRef<VoiceModeStatus>('idle');

  const setStatusSafe = useCallback((next: VoiceModeStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  /** 助手最新一条消息的正文与是否在跑（逐 token 变化） */
  const assistantText = useAuiState((s) => {
    const messages = s.thread.messages;
    const last = messages[messages.length - 1];
    if (!last || last.role !== 'assistant') return '';
    return extractText(last.content as readonly unknown[]);
  });
  const isRunning = useAuiState((s) => s.thread.isRunning);
  /** isRunning 的实时镜像：播放器与采集器回调只在创建时拿到一次闭包，必须读 ref */
  const isRunningRef = useRef(false);
  isRunningRef.current = isRunning;

  /** 读语音配置：决定能否进入语音模式、用哪个模型 */
  const loadConfig = useCallback(async () => {
    try {
      const res = await api<VoiceConfigResponse>(
        `/voice/config${agentId ? `?agentId=${encodeURIComponent(agentId)}` : ''}`,
      );
      setConfig(res);
      return res;
    } catch (err) {
      setError((err as Error).message);
      return null;
    }
  }, [agentId]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  /** 把一句文本合成成 Blob（走服务端代理，密钥不出服务端） */
  const synthesize = useCallback(
    async (text: string): Promise<Blob> => {
      const res = await fetch('/api/v1/voice/speech', {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({agentId, text}),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {error?: string};
        throw new Error(body.error || `语音合成失败（${res.status}）`);
      }
      return res.blob();
    },
    [agentId],
  );

  /** 惰性创建播放器（只在真正进入语音模式后才需要） */
  const ensurePlayer = useCallback((): TtsPlayer => {
    if (playerRef.current) return playerRef.current;
    const player = new TtsPlayer({
      synthesize,
      onSpeakingChange: (speaking) => {
        // 助手出声时抬高麦克风门限，避免被自己的声音打断
        recorderRef.current?.setStartThreshold(speaking ? 0.09 : 0.035);
        // 正在跑 run 时保持「思考中」，避免刚开口就被说成"在说"
        if (speaking) setStatusSafe('speaking');
        else if (statusRef.current === 'speaking') {
          setStatusSafe(isRunningRef.current ? 'thinking' : 'listening');
        }
      },
      onError: (err) => setError(err.message),
    });
    playerRef.current = player;
    return player;
  }, [synthesize, isRunning, setStatusSafe]);

  /** 取消当前 run：先本地停流，再通知服务端终止（服务端默认 detach，必须显式取消） */
  const cancelCurrentRun = useCallback(() => {
    const runId = runIdRef.current;
    try {
      aui.thread().cancelRun();
    } catch {
      // runtime 可能尚未有可取消的 run，忽略
    }
    if (runId) {
      void fetch(`/api/v1/runs/${encodeURIComponent(runId)}/cancel`, {
        method: 'POST',
        credentials: 'include',
      }).catch(() => undefined);
    }
    runIdRef.current = null;
  }, [aui]);

  /** 把识别出的文字作为普通用户消息发出去 */
  const sendUserText = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      const runId = crypto.randomUUID();
      runIdRef.current = runId;
      // 自己的语音尾巴还没落下去，800ms 内不把任何声音当成插话
      ignoreSpeechUntilRef.current = performance.now() + 800;
      spokenCharsRef.current = 0;
      splitterRef.current = createSentenceSplitter();
      aui.composer().setRunConfig({custom: {runId}});
      aui.composer().setText(clean);
      aui.composer().send();
      setStatusSafe('thinking');
    },
    [aui, setStatusSafe],
  );

  /** 一段音频 → 文字 → 发送 */
  const handleUtterance = useCallback(
    async (blob: Blob) => {
      if (transcribingRef.current) return;
      transcribingRef.current = true;
      setStatusSafe('thinking');
      try {
        const audio = await blobToBase64(blob);
        const res = await api<TranscribeResponse>('/voice/transcribe', {
          method: 'POST',
          body: JSON.stringify({agentId, audio, mime: blob.type || 'audio/webm'}),
        });
        setLastUserText(res.text);
        // 上一条 run 还没结束就先取消，避免两轮回复叠在一起
        if (isRunning) cancelCurrentRun();
        sendUserText(res.text);
      } catch (err) {
        setError((err as Error).message);
        setStatusSafe(active ? 'listening' : 'idle');
      } finally {
        transcribingRef.current = false;
      }
    },
    [agentId, isRunning, cancelCurrentRun, sendUserText, setStatusSafe, active],
  );

  /** 进入语音模式 */
  const start = useCallback(async () => {
    if (active) return;
    setError(null);
    const cfg = await loadConfig();
    if (!cfg) return;
    if (!cfg.asrAvailable || !cfg.ttsAvailable) {
      setError('语音模型未配置：请到「设置 → 模型」添加 ASR 与 TTS 模型');
      setStatusSafe('error');
      return;
    }
    if (cfg.ttsProtocolLimited) {
      setError('当前语音合成供应商的协议暂不支持，请换成 MiniMax / OpenAI 兼容模型');
      setStatusSafe('error');
      return;
    }

    const recorder = new UtteranceRecorder({
      onUtterance: (blob) => void handleUtterance(blob),
      onLevel: setLevel,
      // 助手正在说 / 正在跑的时候用户开口 = 打断
      onSpeechStart: () => {
        if (performance.now() < ignoreSpeechUntilRef.current) return;
        const player = playerRef.current;
        const current = statusRef.current;
        if (player?.isSpeaking) player.stop();
        // 只在助手正在出声或正在生成时才打断；纯待机状态下开口就是正常说话
        if (current === 'speaking' || current === 'thinking' || isRunningRef.current) {
          player?.stop();
          cancelCurrentRun();
          splitterRef.current = createSentenceSplitter();
          spokenCharsRef.current = 0;
          setSpeakingText('');
          setStatusSafe('listening');
        }
      },
      onError: (err) => {
        setError(err.message);
        setStatusSafe('error');
      },
    });

    try {
      await recorder.start();
    } catch (err) {
      setError(
        (err as Error).name === 'NotAllowedError'
          ? '麦克风权限被拒绝：请在浏览器地址栏允许使用麦克风'
          : `无法打开麦克风：${(err as Error).message}`,
      );
      setStatusSafe('error');
      return;
    }
    recorderRef.current = recorder;
    ensurePlayer();
    setActive(true);
    setStatusSafe('listening');
  }, [
    active,
    loadConfig,
    handleUtterance,
    isRunning,
    cancelCurrentRun,
    ensurePlayer,
    setStatusSafe,
  ]);

  /** 退出语音模式：先停麦克风，再停播放与 run */
  const stop = useCallback(() => {
    recorderRef.current?.stop();
    recorderRef.current = null;
    playerRef.current?.stop();
    playerRef.current = null;
    splitterRef.current = createSentenceSplitter();
    spokenCharsRef.current = 0;
    setActive(false);
    setLevel(0);
    setSpeakingText('');
    setStatusSafe('idle');
  }, [setStatusSafe]);

  /** 外部把 enabled 关掉时自动退出（例如切换到别的 Agent） */
  useEffect(() => {
    if (!enabled && active) stop();
  }, [enabled, active, stop]);

  /** 离开页面时释放麦克风，避免录音指示灯一直亮 */
  useEffect(() => {
    return () => {
      recorderRef.current?.stop();
      playerRef.current?.stop();
    };
  }, []);

  /**
   * 助手正文增量 → 分句 → 入队合成。
   *
   * 用「已念字符数」做游标，而不是在每次渲染里重算整段，
   * 这样即使消息被后端补齐（例如工具调用后重新组装）也不会重复念。
   */
  useEffect(() => {
    if (!active) return;
    const player = playerRef.current;
    const splitter = splitterRef.current;
    if (!player || !splitter) return;

    const consumed = spokenCharsRef.current;
    // 文本变短（新消息 / 重新加载）时重置游标，避免错位
    if (assistantText.length < consumed) {
      spokenCharsRef.current = 0;
      splitterRef.current = createSentenceSplitter();
      return;
    }
    const delta = assistantText.slice(consumed);
    if (!delta) return;
    spokenCharsRef.current = assistantText.length;

    for (const sentence of splitter.push(delta)) {
      setSpeakingText(sentence);
      player.enqueue(sentence);
    }
  }, [assistantText, active]);

  /** run 结束后把残留半句念完 */
  useEffect(() => {
    if (!active) return;
    if (isRunning) return;
    const player = playerRef.current;
    const splitter = splitterRef.current;
    if (!player || !splitter) return;
    const rest = splitter.flush();
    if (rest) {
      setSpeakingText(rest);
      player.enqueue(rest);
    }
  }, [isRunning, active]);

  /** 没有在跑、也没在念时回到「待机听你说」 */
  useEffect(() => {
    if (!active) return;
    if (isRunning) return;
    if (playerRef.current?.isSpeaking) return;
    if (statusRef.current === 'thinking' || statusRef.current === 'speaking') {
      setStatusSafe('listening');
    }
  }, [isRunning, active, setStatusSafe]);

  const clearError = useCallback(() => {
    setError(null);
    if (active) setStatusSafe('listening');
    else setStatusSafe('idle');
  }, [active, setStatusSafe]);

  return useMemo(
    () => ({
      active,
      status,
      level,
      lastUserText,
      speakingText,
      error,
      config,
      start,
      stop,
      clearError,
    }),
    [active, status, level, lastUserText, speakingText, error, config, start, stop, clearError],
  );
}
