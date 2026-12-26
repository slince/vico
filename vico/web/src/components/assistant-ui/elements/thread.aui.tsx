"use client";

import {
  ComposerAddAttachment,
  ComposerAttachments,
  UserMessageAttachments,
} from "@/components/assistant-ui/elements/attachment.aui";
import {File} from "@/components/assistant-ui/elements/file";
import {ThreadFollowupSuggestions} from "@/components/assistant-ui/elements/follow-up-suggestions.aui";
import {Image} from "@/components/assistant-ui/elements/image";
import {MarkdownText} from "@/components/assistant-ui/elements/markdown-text";
import {SystemNotices} from "@/components/assistant-ui/elements/system-notice";
import {MessageTokenUsage} from "@/components/assistant-ui/message-token-usage";
import {
  Reasoning,
  ReasoningContent,
  ReasoningRoot,
  ReasoningText,
  ReasoningTrigger,
} from "@/components/assistant-ui/elements/reasoning.aui";
import {ToolFallback} from "@/components/assistant-ui/elements/tool-fallback.aui";
import {TooltipIconButton} from "@/components/assistant-ui/elements/tooltip-icon-button";
import {VoiceModeAction} from "@/components/assistant-ui/elements/voice-sheet";
import {Button} from "@/components/ui/button";
import {Skeleton} from "@/components/ui/skeleton";
import {cn} from "@/lib/utils";
import {
  ActionBarMorePrimitive,
  ActionBarPrimitive,
  type AssistantState,
  AuiIf,
  BranchPickerPrimitive,
  ComposerPrimitive,
  ErrorPrimitive,
  type FileMessagePartComponent,
  groupPartByType,
  type ImageMessagePartComponent,
  MessagePrimitive,
  SuggestionPrimitive,
  type TextMessagePartComponent,
  type ThreadMessage,
  ThreadPrimitive,
  type ToolCallMessagePartComponent,
  useAuiState,
} from "@assistant-ui/react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  AudioLinesIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  MicIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PhoneIcon,
  RefreshCwIcon,
  SquareIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
} from "lucide-react";
import {
  type ComponentType,
  createContext,
  type FC,
  type PropsWithChildren,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {useEarlierPages} from "@vico/assistant-ui-runtime";
import {useTranslation} from "react-i18next";
import {AssistantThinking} from "@/components/assistant-ui/assistant-thinking";
import {CompletedActivityGroup} from "@/components/assistant-ui/elements/message-run-activity";
import {AutoOpenToolGroup} from "@/components/assistant-ui/auto-open-tool-group";
import {AgentSelectorAction} from "@/components/assistant-ui/agent-selector-action";
import {ApprovalModeSelectorAction} from "@/components/assistant-ui/approval-mode-selector-action";
import {ComposerSlashCommands} from "@/components/assistant-ui/composer-slash-commands";
import {ContextDisplayAction} from "@/components/assistant-ui/context-display-action";
import {ModelSelectorAction} from "@/components/assistant-ui/model-selector-action";
import {WorkspaceSelectorAction} from "@/components/assistant-ui/workspace-selector-action";
import {ExecutionEnvSelectorAction} from "@/components/assistant-ui/execution-env-selector-action";
import {useChat} from "@/providers/chat-provider";
import {useSystemNoticeStore} from "@/stores/system-notice-store";

export type ThreadGroupPart = MessagePrimitive.GroupedParts.GroupPart;

/**
 * Optional component overrides for the thread. `AssistantMessage` and
 * `Welcome` replace whole sections; `ReasoningGroup` overrides how reasoning
 * part groups render.
 *
 * 工具调用 running / 审批 / 失败态在正文平铺渲染；推理与工具调用始终平铺，
 * 不再做消息级折叠（折叠只发生在 turn 维度）。`ToolFallback` / `ToolGroup` /
 * `TaskGroup` 三个槽位仅为向后兼容保留，默认渲染管线不再读取。
 */
export type ThreadComponents = {
  AssistantMessage?: ComponentType | undefined;
  Welcome?: ComponentType | undefined;
  ToolFallback?: ToolCallMessagePartComponent | undefined;
  ToolGroup?:
    | ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>>
    | undefined;
  ReasoningGroup?:
    | ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>>
    | undefined;
  TaskGroup?: ComponentType<{ group: ThreadGroupPart }> | undefined;
};

const messageGroupBy = groupPartByType({
  reasoning: ["group-chainOfThought", "group-reasoning"],
  // 工具调用不分组（作为独立 part 平铺渲染）；推理与工具始终平铺，不做消息级折叠
  "tool-call": [],
  "standalone-tool-call": [],
});

type ThreadGroupKey =
  | "group-chainOfThought"
  | "group-reasoning"
  | "group-tool"
  | "group-task";

const TASK_GROUP_PATH: readonly ThreadGroupKey[] = [
  "group-chainOfThought",
  "group-task",
];

const taskAwareGroupBy = (
  part: Parameters<typeof messageGroupBy>[0],
  context?: Parameters<typeof messageGroupBy>[1],
): readonly ThreadGroupKey[] => {
  const path = messageGroupBy(part, context);
  return part.type === "tool-call" &&
    part.messages !== undefined &&
    path.length > 0 &&
    !context?.toolUIs?.[part.toolName]?.length
    ? TASK_GROUP_PATH
    : path;
};

export type ThreadProps = {
  components?: ThreadComponents | undefined;
  autoFocus?: boolean | undefined;
};

const EMPTY_COMPONENTS: ThreadComponents = {};

const ThreadComponentsContext =
  createContext<ThreadComponents>(EMPTY_COMPONENTS);

/**
 * 一条 assistant 消息的分区渲染模式。
 *
 * 一个 turn 只有一条 assistant 消息（历史侧按 turn 合并，流式侧一次 run 一条），
 * 完成后这条消息会被渲染两次：`activity` 进入「已完成」折叠块，`body` 只留最终正文。
 * 未完成（流式中）时不设模式，消息整体平铺。
 */
type TurnMessageMode = "activity" | "body";

/**
 * 渲染「什么都不显示」的占位元素。
 *
 * `MessagePrimitive.GroupedParts` 把渲染函数的 `null` 当作「交给默认/注册 UI 渲染」
 * （见其 `children(...) ?? <DefaultPartFallback/>`），直接 return null 会回落到内置工具卡，
 * 造成折叠区内外的重复渲染。因此这里必须返回一个真实但空渲染的元素。
 */
const HiddenPart: FC = () => null;

const TurnMessageModeContext = createContext<TurnMessageMode | undefined>(
  undefined,
);

// Startup exposes a loading placeholder thread; treat it as a new chat so
// the composer mounts centered. Loads after startup keep the docked layout.
const isNewChatView = (s: AssistantState) =>
  s.thread.messages.length === 0 &&
  (!s.thread.isLoading || s.threads.isLoading);

// A switched thread that is still fetching its history: skeleton, not welcome.
const isHistoryLoadingView = (s: AssistantState) =>
  s.thread.messages.length === 0 &&
  s.thread.isLoading &&
  !s.thread.isDisabled &&
  !s.threads.isLoading;

const ThreadHistorySkeleton: FC = () => {
  const {t} = useTranslation('assistant');

  return (
    <div
      data-slot="aui_thread-history-skeleton"
      role="status"
      className="animate-in fade-in fill-mode-both flex flex-col gap-y-6 [animation-delay:150ms] [animation-duration:200ms]"
    >
      <span className="sr-only">{t('message.loading')}</span>
      <Skeleton className="ml-auto h-9 w-2/5 rounded-xl motion-reduce:animate-none" />
      <div className="flex flex-col gap-y-2">
        <Skeleton className="h-4 w-11/12 motion-reduce:animate-none" />
        <Skeleton className="h-4 w-4/5 motion-reduce:animate-none" />
        <Skeleton className="h-4 w-3/5 motion-reduce:animate-none" />
      </div>
      <Skeleton className="ml-auto h-9 w-1/3 rounded-xl motion-reduce:animate-none" />
      <div className="flex flex-col gap-y-2">
        <Skeleton className="h-4 w-10/12 motion-reduce:animate-none" />
        <Skeleton className="h-4 w-2/3 motion-reduce:animate-none" />
      </div>
    </div>
  );
};

export const Thread: FC<ThreadProps> = ({
  components = EMPTY_COMPONENTS,
  autoFocus = true,
}) => {
  const isEmpty = useAuiState(isNewChatView);

  return (
    <ThreadComponentsContext.Provider value={components}>
      <ThreadRoot isEmpty={isEmpty} autoFocus={autoFocus} />
    </ThreadComponentsContext.Provider>
  );
};

const ThreadRoot: FC<{ isEmpty: boolean; autoFocus: boolean }> = ({
  isEmpty,
  autoFocus,
}) => {
  const { Welcome = ThreadWelcome } = useContext(ThreadComponentsContext);

  return (
    <ThreadPrimitive.Root
      className="aui-root aui-thread-root bg-background @container flex h-full flex-col"
      style={{
        ["--thread-max-width" as string]: "64rem",
        ["--composer-bg" as string]:
          "color-mix(in oklab, var(--color-muted) 30%, transparent)",
        ["--composer-radius" as string]: "1rem",
        ["--composer-padding" as string]: "8px",
      }}
    >
      <ThreadPrimitive.Viewport
        // 用默认 bottom 锚定：turnAnchor="top" 会注入 data-aui-top-anchor-reserve 补偿元素，
        // 而折叠区把最后一条消息渲染了两份（活动/正文各一个 root），target 会命中折叠区那份，
        // 补偿高度被塞进 CollapsibleContent 里（收起失效、展开多一块空白）。
        data-slot="aui_thread-viewport"
        className="relative flex flex-1 flex-col overflow-x-auto overflow-y-scroll scroll-smooth"
      >
        <div
          className={cn(
            "mx-auto flex w-full max-w-(--thread-max-width) flex-1 flex-col px-4 pt-4",
            isEmpty && "justify-center",
          )}
        >
          <AuiIf condition={isNewChatView}>
            <Welcome />
          </AuiIf>
          <AuiIf condition={isHistoryLoadingView}>
            <ThreadHistorySkeleton />
          </AuiIf>

          <EarlierMessagesLoader />

          <div
            data-slot="aui_message-group"
            className="mb-14 flex flex-col gap-y-6 empty:hidden"
          >
            <ThreadMessageList />
          </div>

          {/* 系统通知（如上下文压缩）：独立于 turn 的提示，位于最新 turn 与 composer 之间 */}
          <SystemNotices />

          <ThreadPrimitive.ViewportFooter
            className={cn(
              "aui-thread-viewport-footer bg-background flex flex-col gap-4 overflow-visible pb-4 md:pb-6",
              !isEmpty &&
                "sticky bottom-0 mt-auto rounded-t-(--composer-radius)",
            )}
          >
            <ThreadScrollToBottom />
            <ThreadFollowupSuggestions />
            <Composer autoFocus={autoFocus} />
            <AuiIf condition={(s) => isNewChatView(s) && s.composer.isEmpty}>
              <ThreadSuggestions />
            </AuiIf>
          </ThreadPrimitive.ViewportFooter>
        </div>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
};

/**
 * 历史翻页入口：向上加载更早的轮次。
 *
 * local runtime 的 `history.load()` 只拉首屏一页，更早的消息由 `useEarlierPages()` 拉取后
 * 重新导入消息仓库；导入会整体替换仓库，所以只在空闲时可用。
 * 插入前记录滚动高度、插入后按差值补偿 scrollTop，避免视野跳走。
 */
const EarlierMessagesLoader: FC = () => {
  const {t} = useTranslation("assistant");
  const {ready, hasMore, loading, error, loadEarlier} = useEarlierPages();
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const messageCount = useAuiState((s) => s.thread.messages.length);
  const anchorRef = useRef<HTMLDivElement>(null);
  const pendingScrollRef = useRef<{height: number; top: number} | null>(null);
  const [hasPaged, setHasPaged] = useState(false);

  useLayoutEffect(() => {
    const pending = pendingScrollRef.current;
    const viewport = anchorRef.current?.closest<HTMLElement>(
      '[data-slot="aui_thread-viewport"]',
    );
    if (!pending || !viewport) return;
    // 内容还没变高说明这一页还没渲染进来，等下一次消息数量变化
    if (viewport.scrollHeight === pending.height) return;
    viewport.scrollTop = pending.top + (viewport.scrollHeight - pending.height);
    pendingScrollRef.current = null;
  }, [messageCount]);

  if (!ready || messageCount === 0) return null;
  if (!hasMore && !hasPaged) return null;

  const handleClick = async () => {
    const viewport = anchorRef.current?.closest<HTMLElement>(
      '[data-slot="aui_thread-viewport"]',
    );
    pendingScrollRef.current = viewport
      ? {height: viewport.scrollHeight, top: viewport.scrollTop}
      : null;
    setHasPaged(true);
    await loadEarlier();
  };

  return (
    <div ref={anchorRef} className="flex flex-col items-center gap-1 py-2">
      {hasMore ? (
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-foreground rounded-full text-xs"
          disabled={loading || isRunning}
          onClick={handleClick}
        >
          {loading ? t("thread.loadingEarlier") : t("thread.loadEarlier")}
        </Button>
      ) : (
        <span className="text-muted-foreground/60 text-xs">
          {t("thread.atEarliest")}
        </span>
      )}
      {/* 失败不再静默：把原因摆在按钮下面，点一次就能看见 */}
      {error && (
        <span className="text-destructive text-xs">
          {t("thread.loadEarlierFailed")}: {error}
        </span>
      )}
    </div>
  );
};

type VoiceRunPosition = "single" | "start" | "middle" | "end";

const useVoiceRunPosition = (): VoiceRunPosition =>
  useAuiState((s) => {
    const before =
      s.thread.messages[s.message.index - 1]?.metadata.modality === "voice";
    const after =
      s.thread.messages[s.message.index + 1]?.metadata.modality === "voice";
    if (before) return after ? "middle" : "end";
    return after ? "start" : "single";
  });

const SpokenText: TextMessagePartComponent = ({ text }) => (
  <p className="aui-spoken-message-text m-0">{text}</p>
);

const SpokenMessage: FC = () => {
  const {t} = useTranslation('assistant');
  const role = useAuiState((s) => s.message.role);
  const position = useVoiceRunPosition();
  const isSpeaking = useAuiState(
    (s) =>
      s.message.role === "assistant" && s.message.status?.type === "running",
  );
  const opensExchange = position === "start" || position === "single";

  return (
    <MessagePrimitive.Root
      data-slot="aui_spoken-message-root"
      data-role={role}
      data-voice-run={position}
      className={cn(
        "aui-spoken-message bg-muted/40 mx-2 px-3 py-1.5 [contain-intrinsic-size:auto_48px] [content-visibility:auto]",
        position === "single" && "rounded-xl py-2",
        position === "start" && "rounded-t-xl pt-2",
        position === "middle" && "-mt-6",
        position === "end" && "-mt-6 rounded-b-xl pb-2",
      )}
    >
      {opensExchange && (
        <div
          data-slot="aui_spoken-exchange-header"
          className="text-muted-foreground mb-1.5 flex items-center gap-1.5 text-xs"
        >
          <PhoneIcon className="size-3" aria-hidden />
          <span>{t('voice.conversation')}</span>
        </div>
      )}
      <div
        data-slot="aui_spoken-message-content"
        className="text-foreground flex items-start gap-2 text-sm leading-relaxed"
      >
        <span className="text-muted-foreground mt-1 shrink-0" aria-hidden>
          {role === "user" ? (
            <MicIcon className="size-3.5" />
          ) : (
            <AudioLinesIcon className="size-3.5" />
          )}
        </span>
        <span className="sr-only">
          {role === "user" ? t('voice.youSaid') : t('voice.assistantSaid')}
        </span>
        <div className="min-w-0 flex-1 wrap-break-word">
          <MessagePrimitive.Parts components={{ Text: SpokenText }} />
          {isSpeaking && (
            <span
              data-slot="aui_spoken-message-indicator"
              role="status"
              className="text-muted-foreground ms-1 animate-pulse font-sans"
              aria-label={t('voice.assistantSpeaking')}
            >
              ●
            </span>
          )}
        </div>
        <SpokenActionBar />
      </div>
    </MessagePrimitive.Root>
  );
};

const SpokenActionBar: FC = () => {
  const {t} = useTranslation('assistant');

  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="always"
      className="aui-spoken-action-bar text-muted-foreground flex shrink-0 gap-1"
    >
      <ActionBarPrimitive.Copy asChild>
        <TooltipIconButton tooltip={t('message.copy')} className="size-6">
          <AuiIf condition={(s) => s.message.isCopied}>
            <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
          </AuiIf>
          <AuiIf condition={(s) => !s.message.isCopied}>
            <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
          </AuiIf>
        </TooltipIconButton>
      </ActionBarPrimitive.Copy>
    </ActionBarPrimitive.Root>
  );
};

const ThreadScrollToBottom: FC = () => {
  const {t} = useTranslation('assistant');

  return (
    <ThreadPrimitive.ScrollToBottom asChild>
      <TooltipIconButton
        tooltip={t('thread.scrollToBottom')}
        variant="outline"
        className="aui-thread-scroll-to-bottom dark:border-border dark:bg-background dark:hover:bg-accent absolute -top-12 z-10 self-center rounded-full p-4 disabled:invisible"
      >
        <ArrowDownIcon />
      </TooltipIconButton>
    </ThreadPrimitive.ScrollToBottom>
  );
};

const ThreadWelcome: FC = () => {
  const {t} = useTranslation('assistant');

  return (
    <div className="aui-thread-welcome-root mb-6 flex flex-col px-2">
      <p className="aui-thread-welcome-message-inner fade-in slide-in-from-bottom-1 animate-in fill-mode-both text-2xl font-medium tracking-tight duration-200">
        {t('welcome.title')}
      </p>
    </div>
  );
};

const ThreadSuggestions: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestions flex w-full flex-col">
      <ThreadPrimitive.Suggestions>
        {() => <ThreadSuggestionItem />}
      </ThreadPrimitive.Suggestions>
    </div>
  );
};

const ThreadSuggestionItem: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestion-display fade-in slide-in-from-bottom-2 animate-in fill-mode-both duration-200">
      <SuggestionPrimitive.Trigger send asChild>
        <button
          type="button"
          className="aui-thread-welcome-suggestion group hover:bg-foreground/[0.03] focus-visible:ring-ring/50 flex w-full items-baseline gap-2.5 rounded-md px-2 py-2 text-start text-sm transition-colors outline-none focus-visible:ring-1 motion-reduce:transition-none"
        >
          <span
            aria-hidden
            className="text-muted-foreground/60 group-hover:text-foreground font-mono text-xs transition-colors motion-reduce:transition-none"
          >
            {">"}
          </span>
          <span className="min-w-0 flex-1 truncate">
            <SuggestionPrimitive.Title className="aui-thread-welcome-suggestion-text-1 text-foreground" />{" "}
            <SuggestionPrimitive.Description className="aui-thread-welcome-suggestion-text-2 text-muted-foreground empty:hidden" />
          </span>
        </button>
      </SuggestionPrimitive.Trigger>
    </div>
  );
};

/** 当前会话是否有「手动压缩」在途中（期间锁 composer，避免用户发出排队的消息） */
function useManualCompacting(): boolean {
  const { threadId } = useChat();
  return useSystemNoticeStore((state) =>
    threadId ? state.manualCompacting[threadId] === true : false,
  );
}

const Composer: FC<{ autoFocus: boolean }> = ({ autoFocus }) => {
  const {t} = useTranslation('assistant');
  const compacting = useManualCompacting();

  return (
    <ComposerPrimitive.TriggerPopoverRoot>
      <ComposerSlashCommands />
      <ComposerPrimitive.Root className="aui-composer-root relative flex w-full flex-col">
        <ComposerPrimitive.AttachmentDropzone asChild>
          <div
            data-slot="aui_composer-shell"
            className="border-foreground/10 focus-within:border-foreground/25 data-[dragging=true]:border-ring flex w-full cursor-text flex-col gap-2 rounded-(--composer-radius) border bg-(--composer-bg) p-(--composer-padding) transition-[border-color] data-[dragging=true]:border-dashed data-[dragging=true]:bg-[color-mix(in_oklab,var(--color-accent)_50%,var(--color-background))]"
          >
            <ComposerAttachments />
            <ComposerPrimitive.Input
              // 手动压缩期间禁用输入：会话锁已被压缩占用，此时发送只会排队
              disabled={compacting}
              placeholder={compacting ? t('composer.compacting') : t('composer.placeholder')}
              className={cn(
                'aui-composer-input caret-primary placeholder:text-muted-foreground/60 max-h-48 min-h-10 w-full resize-none bg-transparent px-2.5 py-1 text-base leading-6 outline-none',
                compacting && 'cursor-not-allowed opacity-60',
              )}
              rows={1}
              autoFocus={autoFocus}
              enterKeyHint="send"
              aria-label={t('composer.inputLabel')}
            />
            <ComposerAction />
          </div>
        </ComposerPrimitive.AttachmentDropzone>
      </ComposerPrimitive.Root>
    </ComposerPrimitive.TriggerPopoverRoot>
  );
};

const ComposerAction: FC = () => {
  const {t} = useTranslation('assistant');
  const compacting = useManualCompacting();

  // The stop control only cancels the send while no run it could stop is going.
  const isSending = useAuiState(
    (s) =>
      s.composer.submission !== undefined &&
      !(s.thread.isRunning && s.thread.capabilities.cancel),
  );

  return (
    <div className="aui-composer-action-wrapper relative flex items-center justify-between">
      <div className="flex items-center gap-1.5">
        <AgentSelectorAction />
        <WorkspaceSelectorAction />
        <ExecutionEnvSelectorAction />
        <ModelSelectorAction />
        <ApprovalModeSelectorAction />
        <ContextDisplayAction />
        <ComposerAddAttachment />
      </div>
      <div className="flex items-center gap-1.5">
        {/* 语音对话：Agent 开启语音后出现，点开进入持续对话模式 */}
        <VoiceModeAction />
        <AuiIf condition={(s) => s.thread.capabilities.dictation}>
          <AuiIf condition={(s) => s.composer.dictation == null}>
            <ComposerPrimitive.Dictate asChild>
              <TooltipIconButton
                tooltip={t('voice.input')}
                side="bottom"
                type="button"
                variant="ghost"
                size="icon"
                className="aui-composer-dictate text-muted-foreground hover:text-foreground size-7 rounded-full"
                aria-label={t('thread.startVoice')}
              >
                <MicIcon className="aui-composer-dictate-icon size-4" />
              </TooltipIconButton>
            </ComposerPrimitive.Dictate>
          </AuiIf>
          <AuiIf condition={(s) => s.composer.dictation != null}>
            <ComposerPrimitive.StopDictation asChild>
              <TooltipIconButton
                tooltip={t('voice.stopDictation')}
                side="bottom"
                type="button"
                variant="ghost"
                size="icon"
                className="aui-composer-stop-dictation text-destructive size-7 rounded-full"
                aria-label={t('thread.stopVoice')}
              >
                <SquareIcon className="aui-composer-stop-dictation-icon size-3.5 animate-pulse fill-current" />
              </TooltipIconButton>
            </ComposerPrimitive.StopDictation>
          </AuiIf>
        </AuiIf>
        <AuiIf
          condition={(s) =>
            !s.composer.canCancel ||
            (s.thread.voice !== undefined &&
              s.composer.submission === undefined)
          }
        >
          <ComposerPrimitive.Send asChild>
            <TooltipIconButton
              tooltip={t('thread.sendMessage')}
              side="bottom"
              type="button"
              variant="default"
              size="icon"
              className="aui-composer-send size-7 rounded-full"
              disabled={compacting}
              aria-label={t('thread.sendMessage')}
            >
              <ArrowUpIcon className="aui-composer-send-icon size-4" />
            </TooltipIconButton>
          </ComposerPrimitive.Send>
        </AuiIf>
        <AuiIf
          condition={(s) =>
            s.composer.canCancel &&
            (s.thread.voice === undefined ||
              s.composer.submission !== undefined)
          }
        >
          <ComposerPrimitive.Cancel asChild>
            <Button
              type="button"
              variant="default"
              size="icon"
              className="aui-composer-cancel size-7 rounded-full"
              aria-label={isSending ? t('composer.cancelSending') : t('thread.stopGenerating')}
            >
              <SquareIcon className="aui-composer-cancel-icon size-3.5 fill-current" />
            </Button>
          </ComposerPrimitive.Cancel>
        </AuiIf>
      </div>
    </div>
  );
};

const MessageError: FC = () => {
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root className="aui-message-error-root border-destructive bg-destructive/10 text-destructive dark:bg-destructive/5 mt-2 rounded-md border p-3 text-sm dark:text-red-200">
        <ErrorPrimitive.Message className="aui-message-error-message line-clamp-2" />
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
};

const AssistantMessage: FC = () => {
  const {
    ToolFallback: ToolFallbackComponent = ToolFallback,
    ToolGroup,
    ReasoningGroup,
    TaskGroup: TaskGroupComponent,
  } = useContext(ThreadComponentsContext);

  // 推理与工具始终平铺（消息级折叠已移除，折叠只发生在 turn 维度）
  const groupBy = TaskGroupComponent ? taskAwareGroupBy : messageGroupBy;

  // 分区渲染模式：undefined = 未完成，整体平铺；activity / body = 完成后拆两段
  const mode = useContext(TurnMessageModeContext);
  const isComplete = useAuiState(
    (s) => s.message.status?.type === "complete",
  );

  // 正文锚点：消息里最后一个 text part（多 step 时只有它能留在正文）
  const lastTextPartId = useAuiState((s) => {
    const content = s.message.content;
    for (let i = content.length - 1; i >= 0; i -= 1) {
      const part = content[i];
      if (part.type === "text") return part.id;
    }
    return undefined;
  });

  // 折叠区内的消息隐藏 footer 与占位
  const footerHidden = mode === "activity" || !isComplete;

  const ACTION_BAR_PT = "pt-1.5";
  // Keep the action bar inside the contained root's paint box, then cancel its reserved space in flow.
  const ACTION_BAR_HEIGHT = `min-h-7.5 ${ACTION_BAR_PT}`;

  return (
    <MessagePrimitive.Root
      data-slot="aui_assistant-message-root"
      data-role="assistant"
      className={cn(
        "fade-in slide-in-from-bottom-1 animate-in relative duration-150",
        // 折叠区内的消息不启用 content-visibility：面板收起时内容被跳过渲染，
        // Base UI 量到的 --collapsible-panel-height 是 200px 的占位高度而不是真实高度，
        // 展开时就会先撑到占位高度再缩回真实高度（表现为展开闪一下）
        mode === "body" && "[contain-intrinsic-size:auto_200px] [content-visibility:auto]",
        !footerHidden && "-mb-7.5 pb-7.5",
      )}
    >
      <div
        data-slot="aui_assistant-message-content"
        className="text-foreground px-2 leading-relaxed wrap-break-word"
      >
        <MessagePrimitive.GroupedParts groupBy={groupBy}>
          {({ part, children }) => {
            // 完成态拆两段：折叠区只留活动，折叠区外只留最后一段正文
            if (mode !== undefined) {
              const isBodyText = part.type === "text" && part.id === lastTextPartId;
              // activity 只藏正文段；body 只留正文段
              if (mode === "activity" ? isBodyText : !isBodyText) {
                return <HiddenPart />;
              }
            }

            switch (part.type) {
              case "group-chainOfThought":
                return <div data-slot="aui_chain-of-thought">{children}</div>;
              case "group-task":
                return TaskGroupComponent ? (
                  <TaskGroupComponent group={part} />
                ) : null;
              case "group-tool":
                if (ToolGroup) {
                  return <ToolGroup group={part}>{children}</ToolGroup>;
                }
                return (
                  <AutoOpenToolGroup group={part}>{children}</AutoOpenToolGroup>
                );
              case "group-reasoning": {
                if (ReasoningGroup) {
                  return (
                    <ReasoningGroup group={part}>{children}</ReasoningGroup>
                  );
                }
                const running = part.status.type === "running";
                return (
                  <ReasoningRoot streaming={running}>
                    <ReasoningTrigger active={running} />
                    <ReasoningContent aria-busy={running}>
                      <ReasoningText>{children}</ReasoningText>
                    </ReasoningContent>
                  </ReasoningRoot>
                );
              }
              case "text":
                return <MarkdownText />;
              case "reasoning":
                return <Reasoning {...part} />;
              case "tool-call":
                return part.toolUI ?? <ToolFallbackComponent {...part} />;
              case "data":
                return part.dataRendererUI;
              case "file":
                return (
                  <div data-slot="aui_assistant-message-file" className="py-1">
                    <File {...part} />
                  </div>
                );
              case "image":
                return (
                  <div data-slot="aui_assistant-message-image" className="py-1">
                    <Image {...part} />
                  </div>
                );
              case "indicator":
              default:
                return null;
            }
          }}
        </MessagePrimitive.GroupedParts>
        {/* 运行中的活动指示（思考中 / 正在执行某工具 + 已用时）；非运行态内部自动返回 null */}
        <AssistantThinking className="mt-2" />
        <MessageError />
      </div>

      {!footerHidden && (
        <div
          data-slot="aui_assistant-message-footer"
          className={cn("ms-2 flex items-center", ACTION_BAR_HEIGHT)}
        >
          <BranchPicker />
          <AssistantActionBar />
        </div>
      )}
    </MessagePrimitive.Root>
  );
};

const AssistantActionBar: FC = () => {
  const {t} = useTranslation('assistant');

  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-assistant-action-bar-root text-muted-foreground animate-in fade-in col-start-3 row-start-2 -ms-1 flex gap-1 duration-200"
    >
      <ActionBarPrimitive.Copy asChild>
        <TooltipIconButton tooltip={t('message.copy')}>
          <AuiIf condition={(s) => s.message.isCopied}>
            <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
          </AuiIf>
          <AuiIf condition={(s) => !s.message.isCopied}>
            <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
          </AuiIf>
        </TooltipIconButton>
      </ActionBarPrimitive.Copy>
      <AuiIf condition={(s) => s.thread.capabilities.feedback}>
        <ActionBarPrimitive.FeedbackPositive asChild>
          <TooltipIconButton
            tooltip={t('feedback.helpful')}
            className="data-[submitted=true]:bg-accent data-[submitted=true]:text-accent-foreground"
          >
            <ThumbsUpIcon />
          </TooltipIconButton>
        </ActionBarPrimitive.FeedbackPositive>
        <ActionBarPrimitive.FeedbackNegative asChild>
          <TooltipIconButton
            tooltip={t('feedback.notHelpful')}
            className="data-[submitted=true]:bg-accent data-[submitted=true]:text-accent-foreground"
          >
            <ThumbsDownIcon />
          </TooltipIconButton>
        </ActionBarPrimitive.FeedbackNegative>
      </AuiIf>
      <ActionBarPrimitive.Reload asChild>
        <TooltipIconButton tooltip={t('thread.refresh')}>
          <RefreshCwIcon />
        </TooltipIconButton>
      </ActionBarPrimitive.Reload>
      <MessageTokenUsage />
      <ActionBarMorePrimitive.Root>
        <ActionBarMorePrimitive.Trigger asChild>
          <TooltipIconButton
            tooltip={t('thread.more')}
            className="data-[state=open]:bg-accent"
          >
            <MoreHorizontalIcon />
          </TooltipIconButton>
        </ActionBarMorePrimitive.Trigger>
        <ActionBarMorePrimitive.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className="aui-action-bar-more-content bg-popover text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-[8rem] overflow-hidden rounded-xl border p-1.5"
        >
          <ActionBarPrimitive.ExportMarkdown asChild>
            <ActionBarMorePrimitive.Item className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none">
              <DownloadIcon className="size-4" />
              {t('thread.export')}
            </ActionBarMorePrimitive.Item>
          </ActionBarPrimitive.ExportMarkdown>
        </ActionBarMorePrimitive.Content>
      </ActionBarMorePrimitive.Root>
    </ActionBarPrimitive.Root>
  );
};

const UserFilePart: FileMessagePartComponent = (part) => (
  <div data-slot="aui_user-message-file" className="py-1">
    <File {...part} />
  </div>
);

const UserImagePart: ImageMessagePartComponent = (part) => (
  <div data-slot="aui_user-message-image" className="py-1">
    <Image {...part} />
  </div>
);

const UserMessage: FC = () => {
  return (
    <MessagePrimitive.Root
      data-slot="aui_user-message-root"
      className="fade-in slide-in-from-bottom-1 animate-in grid auto-rows-auto grid-cols-[minmax(72px,1fr)_auto] content-start gap-y-2 px-2 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto] [&:where(>*)]:col-start-2"
      data-role="user"
    >
      <UserMessageAttachments />

      <div className="aui-user-message-content-wrapper relative col-start-2 min-w-0">
        <div className="aui-user-message-content peer bg-muted text-foreground rounded-(--composer-radius) px-4 py-2 wrap-break-word empty:hidden">
          <MessagePrimitive.Parts
            components={{ File: UserFilePart, Image: UserImagePart }}
          />
        </div>
        <div className="aui-user-action-bar-wrapper absolute start-0 top-1/2 -translate-x-full -translate-y-1/2 pe-2 peer-empty:hidden rtl:translate-x-full">
          <UserActionBar />
        </div>
      </div>

      <BranchPicker
        data-slot="aui_user-branch-picker"
        className="col-span-full col-start-1 -me-1 justify-end"
      />
    </MessagePrimitive.Root>
  );
};

const UserActionBar: FC = () => {
  const {t} = useTranslation('assistant');

  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-user-action-bar-root flex flex-col items-end"
    >
      <ActionBarPrimitive.Edit asChild>
        <TooltipIconButton tooltip={t('thread.edit')} className="aui-user-action-edit">
          <PencilIcon />
        </TooltipIconButton>
      </ActionBarPrimitive.Edit>
    </ActionBarPrimitive.Root>
  );
};

const EditComposer: FC = () => {
  const {t} = useTranslation('assistant');

  return (
    <MessagePrimitive.Root
      data-slot="aui_edit-composer-wrapper"
      className="flex flex-col px-2 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
    >
      <ComposerPrimitive.Root className="aui-edit-composer-root border-foreground/10 focus-within:border-foreground/25 ms-auto flex w-full max-w-[85%] cursor-text flex-col rounded-(--composer-radius) border bg-(--composer-bg) transition-[border-color]">
        <ComposerPrimitive.Input
          className="aui-edit-composer-input text-foreground min-h-14 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-base outline-none"
          autoFocus
        />
        <div className="aui-edit-composer-footer mx-2.5 mb-2.5 flex items-center gap-1.5 self-end">
          <ComposerPrimitive.Cancel asChild>
            <Button variant="ghost" size="sm" className="h-8 px-3">
              {t('thread.cancel')}
            </Button>
          </ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send asChild>
            <Button size="sm" className="h-8 px-3">
              {t('thread.update')}
            </Button>
          </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  );
};

const BranchPicker: FC<BranchPickerPrimitive.Root.Props> = ({
  className,
  ...rest
}) => {
  const {t} = useTranslation('assistant');

  return (
    <BranchPickerPrimitive.Root
      hideWhenSingleBranch
      className={cn(
        "aui-branch-picker-root text-muted-foreground -ms-2 me-2 inline-flex items-center text-xs",
        className,
      )}
      {...rest}
    >
      <BranchPickerPrimitive.Previous asChild>
        <TooltipIconButton tooltip={t('thread.branch.previous')}>
          <ChevronLeftIcon />
        </TooltipIconButton>
      </BranchPickerPrimitive.Previous>
      <span className="aui-branch-picker-state font-medium">
        <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
      </span>
      <BranchPickerPrimitive.Next asChild>
        <TooltipIconButton tooltip={t('thread.branch.next')}>
          <ChevronRightIcon />
        </TooltipIconButton>
      </BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  );
};

// ============================================================================
// turn 维度渲染
//
// 一个 turn = 一条 user 消息 + 一条 assistant 消息。历史侧在 load 时把同一 turn 的多个
// step 合并成一条消息（见 history/agent-message-to-thread-message），流式侧一次 run 本来
// 就只有一条消息，所以这里不再需要按角色切分 turn。
//
// 完成态把这条消息拆两段渲染：活动（推理/工具）与前面 step 的答复收进 turn 级
// 「已完成」折叠块，最后一段正文单独平铺；运行中/审批中/异常则整体平铺。
// ============================================================================

/** `Unstable_MessageById` 的消息渲染配置（按角色/编辑态分派组件） */
type MessageComponentsConfig =
  ThreadPrimitive.Unstable_MessageById.Props["components"];

/**
 * 取消息里最后一个 text part 的 id（正文锚点）。
 *
 * @param message - assistant 消息
 * @returns 正文 part id；没有任何文本时 undefined
 */
function lastTextPartIdOf(message: ThreadMessage): string | undefined {
  const content = message.content;
  for (let i = content.length - 1; i >= 0; i -= 1) {
    const part = content[i];
    if (part?.type === "text") return part.id;
  }
  return undefined;
}

/**
 * 测量一条 assistant 消息的流式生成时长（毫秒）。
 *
 * 以 running/requires-action → complete 为打点边界；历史消息（从未 running）返回 undefined。
 *
 * @param message - assistant 消息
 * @returns 生成时长（毫秒），历史消息为 undefined
 */
function useStreamDuration(message: ThreadMessage): number | undefined {
  const [elapsed, setElapsed] = useState<number | undefined>(undefined);
  const startRef = useRef<number | null>(null);

  const status = message.status?.type;
  const isActive = status === "running" || status === "requires-action";

  // 首次进入运行态打点（起点精确且只记录一次）
  if (isActive && startRef.current === null) {
    startRef.current = Date.now();
  }

  // 完成时结算一次；历史消息（从未 running）保持 undefined
  useEffect(() => {
    if (status === "complete" && startRef.current !== null) {
      setElapsed(Date.now() - startRef.current);
      startRef.current = null;
    }
  }, [status]);

  return elapsed;
}

/**
 * user 消息分派：语音消息走 SpokenMessage，否则走常规 UserMessage。
 */
const ThreadUserMessage: FC = () => {
  const isSpoken = useAuiState((s) => s.message.metadata.modality === "voice");
  if (isSpoken) return <SpokenMessage />;
  return <UserMessage />;
};

/**
 * assistant 消息分派：语音消息走 SpokenMessage，否则走（可被覆盖的）AssistantMessage。
 */
const ThreadAssistantMessage: FC = () => {
  const { AssistantMessage: AssistantMessageComponent = AssistantMessage } =
    useContext(ThreadComponentsContext);
  const isSpoken = useAuiState((s) => s.message.metadata.modality === "voice");
  if (isSpoken) return <SpokenMessage />;
  return <AssistantMessageComponent />;
};

/** 完整消息渲染（user / 运行中的 assistant）——按角色分派 */
const MESSAGE_COMPONENTS: MessageComponentsConfig = {
  UserMessage: ThreadUserMessage,
  AssistantMessage: ThreadAssistantMessage,
  EditComposer,
};

/**
 * 单条 assistant 消息的 turn 渲染。
 *
 * 未完成时整体平铺；完成时若除正文外还有活动，则先渲染「已完成」折叠块（activity 模式），
 * 再渲染只含正文的正文段（body 模式）。
 *
 * @param message - 该 turn 的 assistant 消息
 */
const AssistantTurnMessage: FC<{ message: ThreadMessage }> = ({ message }) => {
  const isComplete = message.status?.type === "complete";
  // running → complete 结算时长（历史消息为 undefined）
  const duration = useStreamDuration(message);

  if (!isComplete) {
    return (
      <ThreadPrimitive.Unstable_MessageById
        messageId={message.id}
        components={MESSAGE_COMPONENTS}
      />
    );
  }

  // 正文锚点之外的一切都算活动（推理、工具、前面 step 的答复）
  const bodyPartId = lastTextPartIdOf(message);
  const hasActivity = message.content.some((part) =>
    part.type === "text" ? part.id !== bodyPartId : true,
  );

  return (
    <>
      {hasActivity && (
        <CompletedActivityGroup elapsed={duration}>
          <TurnMessageModeContext.Provider value="activity">
            <ThreadPrimitive.Unstable_MessageById
              messageId={message.id}
              components={MESSAGE_COMPONENTS}
            />
          </TurnMessageModeContext.Provider>
        </CompletedActivityGroup>
      )}
      <TurnMessageModeContext.Provider value="body">
        <ThreadPrimitive.Unstable_MessageById
          messageId={message.id}
          components={MESSAGE_COMPONENTS}
        />
      </TurnMessageModeContext.Provider>
    </>
  );
};

/**
 * 线程消息列表：user 消息直接渲染，assistant 消息交给 turn 渲染（完成后拆折叠块 + 正文）。
 */
const ThreadMessageList: FC = () => {
  const messages = useAuiState((s) => s.thread.messages);

  return (
    <>
      {messages.map((message) => {
        if (message.role === "user") {
          return (
            <ThreadPrimitive.Unstable_MessageById
              key={message.id}
              messageId={message.id}
              components={MESSAGE_COMPONENTS}
            />
          );
        }
        if (message.role === "assistant") {
          return <AssistantTurnMessage key={message.id} message={message} />;
        }
        // system 消息不参与渲染（过程通知走瞬时的 data-notice 通道）
        return null;
      })}
    </>
  );
};
