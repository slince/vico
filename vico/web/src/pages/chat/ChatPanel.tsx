// 1. React
import {type FC, type ReactNode} from 'react';

// 2. Third-party
import {useTranslation} from 'react-i18next';
import {AuiConfig, AuiProvider, Suggestions, useAui} from '@assistant-ui/react';
import {PanelRight} from 'lucide-react';

// 3. Hooks / Stores
import {useThread} from '@/hooks/use-thread';
import {useThreadTokenUsage} from '@/components/assistant-ui/utils/use-thread-token-usage';
import {BASE_FONT_SIZE, useFontSize} from '@/hooks/use-font-size';
import {useFileExplorerStore} from '@/stores/fileExplorerStore';
import {useAgentSelection} from '@/stores/agent-selection';

// 4. UI / 子组件
import {Thread} from '@/components/assistant-ui/elements/thread.aui';
import {ContextDisplay} from '@/components/assistant-ui/elements/context-display.aui';
import {FileReferenceProvider} from '@/components/assistant-ui/file-reference-context';
import {ChatSidebar} from '@/pages/chat/ChatSidebar';
import {Button} from '@/components/ui/button';

/** 格式化 token 数量为可读字符串 */
function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return `${tokens}`;
}

interface ChatPanelProps {
  threadId?: string;
  /** 顶部标题覆盖 — Agent 主对话页用 Agent 名称替代会话标题 */
  titleOverride?: string;
  /** 标题左侧插槽 — 例如 Agent 头像 */
  headerLeading?: ReactNode;
  /** 标题右侧动作插槽 — 例如「配置」入口 */
  headerActions?: ReactNode;
  /**
   * 右侧面板插槽。
   *
   * 传了就完全替换默认的 ChatSidebar（文件树 / 终端），Agent 对话页用它挂
   * AgentSidePanel；不传则保持 `/chat` 原有的多视图面板行为。
   */
  rightPanel?: ReactNode;
  /**
   * 自定义右侧面板的展开态。
   *
   * 不传时沿用 `/chat` 的行为（展开态存在 fileExplorerStore 里）；Agent 页由
   * 调用方自己持久化，并通过 `onToggleRightPanel` 与之联动。
   */
  rightPanelOpen?: boolean;
  /** 切换自定义右侧面板的展开态；不传则 Agent 页不展示展开按钮 */
  onToggleRightPanel?: () => void;
}

/** 自定义欢迎组件 — 空会话时展示当前 Agent 名称与开始对话提示 */
const Welcome: FC<{ agentName: string }> = ({ agentName }) => {
  const { t } = useTranslation("threads");
  return (
    <div className="aui-thread-welcome-root mb-6 flex flex-col items-center px-4 text-center">
      <h1 className="aui-thread-welcome-message-inner fade-in slide-in-from-bottom-1 animate-in fill-mode-both text-2xl font-semibold duration-200">
        {agentName}
      </h1>
      <p className="text-muted-foreground mt-2 text-sm">
        {t("chatStartHint")}
      </p>
    </div>
  );
};

/**
 * Agent 对话面板 — 聊天区域。
 *
 * 使用 assistant-ui 的 Thread 组件替代手动组装的 ThreadPrimitive + ComposerPrimitive。
 * AssistantRuntimeProvider 由父组件 Chat 提供，此组件仅注册工具并渲染 Thread。
 *
 * 聊天区只负责纯对话；右侧为多视图面板（ChatSidebar，含文件树 / 预览 / 终端）。
 */
/** 顶部标题栏内的 Token 用量显示（回退：无上下文窗口时仅显示原始 token 数） */
const TokenUsageDisplay: FC = () => {
  const usage = useThreadTokenUsage();
  if (!usage || usage.totalTokens === undefined || usage.totalTokens === 0) return null;

  return (
    <span className="text-muted-foreground ml-auto shrink-0 text-xs tabular-nums">
      {formatTokens(usage.totalTokens)} tokens
    </span>
  );
};

/** 顶部标题栏内的上下文用量显示 — 当前 Agent 模型配置了上下文窗口时用 ContextDisplay.Bar */
const ContextDisplayUsage: FC = () => {
  const selectedAgent = useAgentSelection((s) => s.selectedAgent);
  const contextWindow = selectedAgent?.llm?.context_window;

  if (contextWindow && contextWindow > 0) {
    return (
      <ContextDisplay.Ring
        modelContextWindow={contextWindow}
        className="ml-auto shrink-0"
      />
    );
  }

  return <TokenUsageDisplay />;
};


function ThreadWithSuggestions() {
  const aui = useAui();
  const selectedAgent = useAgentSelection((s) => s.selectedAgent);
  const config = AuiConfig({
    suggestions: Suggestions([]),
  });
  return (
    <AuiProvider extends={aui} config={config}>
      <Thread
        components={{
          Welcome: () => <Welcome agentName={selectedAgent?.name ?? ''} />,
        }}
      />
    </AuiProvider>
  );
}

export function ChatPanel({
  threadId,
  titleOverride,
  headerLeading,
  headerActions,
  rightPanel,
  rightPanelOpen,
  onToggleRightPanel,
}: ChatPanelProps) {
  const toggleFileExplorer = useFileExplorerStore((s) => s.toggleFileExplorer);
  const fileExplorerOpen = useFileExplorerStore((s) => s.fileExplorerOpen);
  const { fontSize } = useFontSize();
  const { t } = useTranslation("threads");

  // 面板展开态：自定义面板（Agent 页）由调用方提供，默认面板仍是 /chat 的 store
  const isCustomPanel = rightPanel !== undefined;
  const panelOpen = isCustomPanel ? (rightPanelOpen ?? true) : fileExplorerOpen;
  const togglePanel = isCustomPanel ? onToggleRightPanel : toggleFileExplorer;
  // 只有「当前页面有面板、可切换、且已收起」时才在顶栏给出展开入口
  const showExpandButton = !panelOpen && (isCustomPanel ? !!onToggleRightPanel : !!threadId);

  // 会话标题 — 以服务端数据为准；新会话/未生成标题时回退「新建对话」。
  // 首次对话后由 ChatProvider 的 handleThreadCreated 失效 ['thread', id] 触发刷新。
  const { data: threadData } = useThread(threadId);
  const title =
    threadData?.title && threadData.title !== 'New thread' ? threadData.title : undefined;

  return (
    <div className="flex-1 flex bg-background min-w-0">
      {/* 左侧：topbar + 对话内容区 */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* 顶部工具栏 — 左侧标题 + 右侧 token 用量 / 面板开关 */}
        <div className="h-12 flex items-center px-4 border-b shrink-0 gap-2">
          {headerLeading}
          <span className="text-sm font-medium truncate flex-1 min-w-0">
            {titleOverride ?? title ?? t("newChat")}
          </span>
          {headerActions}
          <ContextDisplayUsage />
          {showExpandButton && (
            <Button
              size="icon"
              variant="ghost"
              onClick={togglePanel}
              title="展开右侧面板"
              className="ml-auto"
            >
              <PanelRight className="size-4" />
            </Button>
          )}
        </div>

        {/* 内容区：纯对话 — zoom 只作用于会话区文字，不影响右侧面板 */}
        <div className="flex-1 min-h-0" style={{ zoom: fontSize / BASE_FONT_SIZE }}>
          <FileReferenceProvider threadId={threadId ?? null}>
            <ThreadWithSuggestions />
          </FileReferenceProvider>
        </div>
      </div>

      {/* 右侧面板 — Agent 页用传入的专属面板，其它页面仍是多视图面板（文件树 / 预览 / 终端） */}
      {isCustomPanel ? (
        // 自定义面板保持挂载、用 display 隐藏：与 /chat 的 ChatSidebar 一致，
        // 收起再展开时不丢页签 / 滚动 / 展开态
        <div className={panelOpen ? 'contents' : 'hidden'}>{rightPanel}</div>
      ) : (
        threadId && <ChatSidebar threadId={threadId} />
      )}
    </div>
  );
}
