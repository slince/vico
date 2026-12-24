/**
 * Assistant UI Runtime hook — vico 协议运行时（`useVicoRuntime`）+ 远程线程列表。
 *
 * 与 Chat.tsx 中 AssistantRuntimeProvider 配合使用：
 * - 线程列表 adapter 由本 hook 注入（依赖 react-query 失效与业务 store）
 * - 消息流 / 历史 / 审批续跑全部交给 `@vico/assistant-ui-runtime`
 * - 新会话创建后经 `onThreadIdChange` 回写路由
 */
import {useCallback, useMemo} from 'react';
import {useTranslation} from 'react-i18next';
import {WebSpeechDictationAdapter} from '@assistant-ui/react';
import {
  createSseTransport,
  useVicoRuntime,
  type NoticePayload,
  type VicoDataFrame,
} from '@vico/assistant-ui-runtime';
import {createThreadListAdapter} from '@/lib/thread-adapter';
import {getResolvedLanguage} from '@/i18n';
import {useSystemNoticeStore} from '@/stores/system-notice-store';

/**
 * i18n 语言 → Web Speech API `SpeechRecognition.lang`（BCP-47）映射。
 */
const SPEECH_LANG_MAP: Record<string, string> = {
  en: 'en-US',
  'zh-CN': 'zh-CN',
  'zh-TW': 'zh-TW',
};

export interface UseAssistantRuntimeOptions {
  /** 固定 Agent ID（Agent 详情页测试对话区传入）；Chat 路由不传，由 composer 选中态决定 */
  agentId?: string;
  /** 可选的 thread ID，用于加载历史消息和继续对话 */
  threadId?: string;
  /** 首次对话创建 thread 后的回调 */
  onThreadCreated?: (threadId: string) => void;
  /** 错误回调 */
  onError?: (error: Error) => void;
  /** 是否启用运行时与线程列表请求，非 Chat 路由关闭 */
  enabled?: boolean;
  /**
   * 按当前路由实时解析 Agent ID（Agent 对话页返回路径上的 Agent）。
   *
   * 与 `agentId` 的区别：`agentId` 是创建 runtime 时的固定值（会进 useMemo 依赖，
   * 变化即重建 adapter 链条）；本回调只被线程初始化与发送时读取，不参与依赖，
   * 因此切 Agent 不会重建 runtime。
   */
  getScopeAgentId?: () => string | undefined;
}

/**
 * 创建 Assistant UI 聊天运行时。
 *
 * @param options - 配置选项
 * @returns AssistantRuntime 实例；enabled 为 false 时返回 null
 */
export function useAssistantRuntime({
  agentId,
  threadId,
  onThreadCreated,
  onError,
  enabled = true,
  getScopeAgentId,
}: UseAssistantRuntimeOptions) {
  // 线程列表适配器 — 传入 agentId 时按该 Agent 过滤；否则列出全部线程
  const threadList = useMemo(
    () => createThreadListAdapter(agentId, enabled, getScopeAgentId),
    [agentId, enabled, getScopeAgentId],
  );

  // 传输层：默认走 /api/v1/chat（vico 协议 SSE）
  const transport = useMemo(() => createSseTransport(), []);

  // 语音听写适配器 — 识别语言跟随应用 i18n 设置，切换语言时重建
  // useTranslation 在这里只为了在语言切换时触发重渲染，让 resolvedLanguage 重新取值
  useTranslation();
  const resolvedLanguage = getResolvedLanguage();
  const dictation = useMemo(
    () =>
      new WebSpeechDictationAdapter({
        // 用归一化语言：en-US 这类标签在映射表里查不到
        language: SPEECH_LANG_MAP[resolvedLanguage] ?? resolvedLanguage,
        continuous: true,
        interimResults: true,
      }),
    [resolvedLanguage],
  );

  // 系统通知：服务端 `data-notice` 帧（transient）→ 本地瞬时 store，由 SystemNotices 渲染
  const beginNotices = useSystemNoticeStore((state) => state.begin);
  const applyNotice = useSystemNoticeStore((state) => state.apply);
  const onData = useCallback(
    (frame: VicoDataFrame, id: string) => {
      if (frame.name !== 'notice') return;
      applyNotice(id, frame.data as NoticePayload);
    },
    [applyNotice],
  );
  // 新一轮 run 开始：清掉上一轮遗留通知，避免过期提示残留
  const onRunStart = useCallback((id: string) => beginNotices(id), [beginNotices]);

  const runtime = useVicoRuntime({
    transport,
    threadList,
    ...(agentId !== undefined && {agentId}),
    ...(threadId !== undefined && {threadId}),
    adapters: {dictation},
    onData,
    onRunStart,
    // 线程真实 ID 变化（新建会话 initialize 成功 / 切换会话）时回写路由：
    // 受控 threadId 一旦停在旧会话，下一次发送就可能带着旧 ID
    onThreadIdChange: (newThreadId) => {
      if (!newThreadId) return;
      onThreadCreated?.(newThreadId);
    },
    ...(onError !== undefined && {onError}),
  });

  return enabled ? runtime : null;
}
