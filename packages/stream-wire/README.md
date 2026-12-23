# @vico/stream-wire

vico 前后端线上协议的编解码。

只有两样东西穿过网络，且都不是新发明的格式：

- **消息**：`AgentMessage`（原生 ModelMessage + 引擎 `id` / `turnId`）
- **流**：引擎的 `ChunkType`（`@vico/stream`）

本包只定义**请求信封**并做两侧投影，刻意与消息内容解耦。

## 快速使用

```ts
// server 侧：把引擎的 chunk 流转成 SSE Response
import { chunkSSEResponse, resumeToModelMessages, vicoMessagesToModelMessages } from '@vico/stream-wire';

app.post('/api/v1/chat', async (req, res) => {
  const body = (await req.json()) as VicoRunRequest;

  const messages = body.messages.length > 0
    ? [{role: 'user', content: body.messages}]
    : resumeToModelMessages(body.resume ?? []);   // 审批续跑：决议 → tool-approval-response

  const chunks = runAgent({messages, config: body.config});
  return chunkSSEResponse(chunks, {'x-thread-id': threadId}, {onEnd: cleanup});
});
```

## API

| 导出 | 说明 |
|---|---|
| `chunkSSEResponse(chunks, headers?, options?)` | `ReadableStream<ChunkType>` 或 `AsyncIterable` → SSE `Response`，每帧 `data: <json>\n\n` |
| `toWireChunk(chunk)` | 单帧投影：丢弃全部 `providerMetadata`，`raw` 的 payload 清空，`Uint8Array` → base64 |
| `vicoMessagesToModelMessages(messages)` | `AgentMessage[]` → 原生 `ModelMessage[]`（引擎 id 不进模型上下文） |
| `resumeToModelMessages(resume)` | 审批决议 → 单条 `tool-approval-response` 工具消息；`scope: 'session'` 时原因换成 `SESSION_SCOPE_REASON` |

`ChunkSSEResponseOptions`：

- `onEnd()`：转发结束（正常结束或断连）后回调，用于回收 run 注册；
- `onDisconnect`：`'abort'`（默认，取消上游流，run 终止）或 `'detach'`（只停转发，上游继续，前端回来按历史接口读回）。

## 请求信封

```ts
interface VicoRunRequest {
  threadId?: string;               // 缺省则服务端新建，ID 经响应头 x-thread-id 回传
  runId: string;
  messages: AgentMessage[];        // 审批续跑时可为空，用 resume 代替
  config?: VicoRunConfig;
  resume?: VicoApprovalResume[];
}

interface VicoRunConfig {
  agentId?: string;
  modelName?: string;
  reasoningEffort?: string;
  approvalMode?: string;
  workspace?: string;
}

interface VicoApprovalResume {
  approvalId: string;              // 与 toolCallId 相同（引擎约定）
  approved: boolean;
  reason?: string;
  scope?: 'turn' | 'session';
}
```
