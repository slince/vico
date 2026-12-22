# assistant-ui 组件参考

> 校准 2026-12-22。路径：`vico/web/src/components/assistant-ui/`。
> 旧版本按 30 个平铺文件逐篇讲解；组件后来重组进 `elements/` 并大量新增，逐篇描述已失效，本版改为**约定 + 索引**，具体 props 以源码为准。

## 一、目录与规模

| 位置 | 内容 |
|---|---|
| `assistant-ui/*.tsx` | 10 个「动作 / 上下文」组件，供 composer 与顶栏插入 |
| `assistant-ui/elements/` | 139 个文件：聊天骨架、消息渲染、工具卡片、语音、可视化等 |
| `assistant-ui/utils/` | 6 个 hook / 纯函数（token 用量、range、task、context 占用等） |

全目录共 148 个 `.tsx`。

## 二、命名约定（重要）

| 后缀 | 含义 | 可否直接复用 |
|---|---|---|
| `*.aui.tsx` | **与 assistant-ui 运行时绑定**：内部用 `useAuiState` / `useThread` 等 hooks，依赖 `AssistantRuntimeProvider` 上下文 | 需在 runtime 内使用 |
| `*.tsx` | **纯展示组件**：只吃 props，不读 runtime 状态，通常配 CVA variants | 任何地方可用 |

成对出现的组件（如 `reasoning.tsx` / `reasoning.aui.tsx`）：无后缀那份是视觉实现，`.aui` 那份负责把 runtime 消息片段接进视觉组件。**改样式改无后缀的，改数据流改 `.aui` 的。**

## 三、常用入口

| 组件 | 作用 |
|---|---|
| `elements/thread.aui.tsx` | 对话主体（消息列表、滚动锚点、运行态） |
| `elements/thread-list.aui.tsx`、`elements/threadlist-sidebar.aui.tsx` | 会话列表 / 侧边栏 |
| `elements/composer.tsx` | 输入框主体（含附件、语音、快捷命令） |
| `elements/markdown-text.tsx` | Markdown 渲染（配 `shiki-highlighter`） |
| `elements/reasoning.aui.tsx` / `reasoning.tsx` | 推理过程折叠展示 |
| `elements/tool-group.aui.tsx` / `tool-group.tsx` | 工具调用分组折叠 |
| `elements/tool-fallback.aui.tsx` | 未注册专用 UI 的工具的兜底渲染 |
| `elements/approval-card.tsx` | 工具 / 命令审批卡片 |
| `elements/message-run-activity.tsx`、`run-activity.tsx` | 单条消息的执行活动（步骤、耗时、用量） |
| `elements/sources.tsx`、`inline-citation.tsx` | 引用来源与行内引用 |
| `elements/file.tsx`、`file-link.tsx`、`file-tree.tsx` | 文件预览与链接 |
| `elements/mermaid-diagram.aui.tsx`、`diagram.tsx`、`chart.tsx` | 图表与图形渲染 |
| `elements/voice-conversation.aui.tsx`、`voice.tsx`、`read-aloud.tsx` | 语音会话与朗读 |

顶层 10 个组件：`model-selector-action`、`approval-mode-selector-action`、`workspace-selector-action`、`agent-selector-action`、`context-display-action`、`composer-slash-commands`、`assistant-thinking`、`auto-open-tool-group`、`file-reference-context`、`message-token-usage`。

## 四、工具卡片的专用 UI 不在本目录

工具调用如何渲染由 `vico/web/src/tools/` 决定（一个工具一个文件，按工具名注册）：

```
src/tools/
├── toolkit.ts              # 工具名 → UI 的注册表
├── tool-summary.ts         # 一句话摘要（折叠态文案）
├── read.tool.ts / edit.tool.ts / bash.tool.ts / grep.tool.ts / glob.tool.ts
├── web-fetch.tool.ts / browser.tool.ts / delegate.tool.ts
├── create-agent.tool.ts / list-agents.tool.ts
├── create-scheduled-task.tool.ts / list-scheduled-tasks.tool.ts
├── knowledge-search.tool.ts / semantic-memory.tool.ts / ask-user.tool.ts / get-weather.tool.ts
└── ToolUIs/                # 复杂工具的独立组件
```

新增工具 UI：在 `src/tools/` 加 `<tool>.tool.ts` 并在 `toolkit.ts` 注册；不注册就落到 `tool-fallback`。

## 五、二次开发注意

- 文案统一走 `react-i18next`（`src/i18n`），不要在组件里写死中文。
- 类名合并用 `@/lib/utils` 的 `cn()`；颜色 / 圆角走 CSS 变量（`index.css`），不要写死色值。
- 用 `elements/` 里现成的状态组件（`empty-state` / `loading-state` / `error-state` / `stopped-run`）覆盖四态，不要自己拼 Skeleton。
- 查找组件直接 `Grep` 关键词搜 `elements/`，不要依赖任何静态索引——文件会增减。

## 六、索引

`elements/` 全部文件（按字母序，`(.aui)` 表示存在同名 `.aui.tsx` 版本）：

```
activity-graph  agent-card  agent-handoff  agent-plan  agent-status(.aui)
approval-card  artifact-card  assistant-modal(.aui)  assistant-sidebar(.aui)  attachment(.aui)
background-inbox  canvas-split  chart  chat-panel  checkpoint-history
code-diff  code-runner  collapsible-root  command-palette  comparison-card
composer  composer-trigger-popover(.aui)  computer-use  confidence-marker  connection-state
context-breakdown  context-display(.aui)  conversation-map(.aui)  conversation-search  cost-meter
data-table  day-separator  diagram  directive-text(.aui)  document-reference
draft-restore  edit-message  elicitation-form  empty-state  error-state
feedback-dialog  file  file-link  file-tree  flow-graph
follow-up-suggestions(.aui)  generative-ui  guardrail-notice  heat-graph  image
image-generation  inline-citation  job-progress  launcher-bubble  loading-state
logos  map-answer  markdown-text  math-block  mcp-config(.aui)
mcp-server-panel  memory-chips  mermaid-diagram(.aui)  message-actions  message-branches
message-pair  message-queue  message-run-activity  message-timing(.aui)  mobile-composer
model-selector(.aui)  number-ticker  onboarding  permission-grant  prompt-library
quota-banner  quote(.aui)  read-aloud  reasoning-effort  reasoning(.aui)
receipt-focus  recommendation-card  regenerate-menu  research-report  retrieval-chunks
reviewable-diff  run-activity  schedule-card  score-breakdown  scroll-anchor
settings-panel  shared-conversation  shiki-highlighter(.aui)  sources(.aui)  speaker-identity
spec-sheet  stopped-run  streaming-text  subagent-list  surfaces
syntax-highlighter  system-notice  task-card(.aui)  terminal-block  thinking-indicator
thread-list(.aui)  thread-search  thread(.aui)  threadlist-sidebar(.aui)  timeline
todo-list  tool-call  tool-error  tool-fallback(.aui)  tool-group(.aui)
tool-timeline  tooltip-icon-button  trace-waterfall  typing-indicator  voice(.aui)
voice-conversation(.aui)  voice-sheet  web-preview  web-search
```
