# @vico/assistant-ui-runtime

vico 协议到 [assistant-ui](https://www.assistant-ui.com/) 的适配层。

引擎侧只有两样东西（`ChunkType` 流 + `AgentMessage` 消息），本包把它们接到 `@assistant-ui/react` 的
`AssistantRuntime` 上，对外只暴露一个运行时入口 `useVicoRuntime`——SSE 解析、部件累积、审批续跑、历史分页
都在包内消化，宿主不需要再依赖 `@vico/stream-wire`。

包为 `private`，不发布；peer 依赖 `@assistant-ui/react ^0.15.29` 与 `react ^19`。

## 快速使用

```tsx
import { createSseTransport, useVicoRuntime } from '@vico/assistant-ui-runtime';

const transport = createSseTransport();          // 默认 /api/v1/chat、/api/v1/runs/:id/cancel、/api/v1/threads/:id
const runtime = useVicoRuntime({
  transport,
  threadList,                                    // 宿主提供的 RemoteThreadListAdapter（侧边栏会话列表）
  threadId: routeThreadId,                       // 受控线程 ID，undefined = 新会话草稿
  onThreadIdChange: (id) => router.replace(id ? `/chat/${id}` : '/chat'),
  onError: (err) => toast(err.message),
});

// runtime 交给 <AssistantRuntimeProvider runtime={runtime}>
```

`transport` 也可自己实现 `VicoTransport`（`run` / `cancel?` / `loadMessages`），
用于换成 WebSocket、Electron IPC 或测试桩。

## 一个会话的装配图

```
<AssistantRuntimeProvider runtime>
  ├─ threadList     RemoteThreadListAdapter   宿主注入（Dubbo/本地库/内存均可）
  ├─ history        createHistoryAdapter({transport, threadId, pageSize})   包内默认
  ├─ chatModel      createVicoChatModelAdapter({transport, ...})            包内默认
  └─ attachments    createImageAttachmentAdapter()                          包内默认，可覆盖
```

`VicoRuntimeOptions` 除了上面三个必要项，还支持：`agentId`（固定 Agent，Agent 详情页测试区用）、
`adapters.dictation` / `adapters.attachments`（覆盖默认）、`resolveThreadId`（替换默认的线程 ID 解析）、
`onData`（服务端 `data-*` 帧，如系统通知）、`onRunStart`、`maxSteps`（单次 run 的 step 上限，默认 50）。

## 分工

| 模块 | 职责 |
|---|---|
| `createSseTransport` | 打 `POST /api/v1/chat`，解析 SSE 帧；`cancelUrl` 中止 run；`loadMessages` 拉历史页 |
| `createVicoChatModelAdapter` | `ChunkType` → assistant-ui 的 content parts（text / reasoning / tool-call / file） |
| `ChunkAccumulator` | 按 `runId` 累积 chunk 成快照，供中断续接与状态回放 |
| `createHistoryAdapter` | 拉历史 + `loadEarlier` 分页；本地草稿线程（`__LOCALID_` 前缀）不发请求 |
| `agentMessagesToThreadMessages` | `AgentMessage[]` → assistant-ui 的 `ThreadMessage[]` |
| `createImageAttachmentAdapter` | 图片附件（默认上限 `DEFAULT_MAX_IMAGE_BYTES`） |
| `collectApprovalResumes` / `markApprovalsSent` | 汇总待审批决议并回传，保证同一次审批不重复发送 |
| `useVicoThreadRuntime` | 单线程 runtime 的底层入口（`useVicoRuntime` 在它之上接线程列表） |
| `useEarlierPages` | 「加载更早」的分页状态 hook |

## 本地草稿线程

新会话在首条消息发出前没有服务端 ID，用 `LOCAL_THREAD_ID_PREFIX`（`__LOCALID_`）开头的占位 ID，
`isRemoteThreadId(id)` 用来判断「这个 ID 是否值得发请求」。草稿线程的历史加载直接返回空仓库。
