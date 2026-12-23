# @vico/stream

引擎层的流式协议与用量计量。

三件事：

1. **`ChunkType`** — 引擎输出的统一 chunk 联合类型（`text-delta` / `reasoning-delta` / `tool-call` / `tool-result` /
   `tool-approval-request` / `finish` / `notice` …），带 `runId`；
2. **`createModelStreamTransformer`** — 把 provider 原生 **V4 流**（`ModelStreamPart`）转成 `ChunkType` 的 `TransformStream`；
3. **用量** — `emptyUsage` / `addUsage` / `addTokenCount` / `fromV4Usage` 做 `UsageMetrics` 的累加与换算。

## 快速使用

```ts
import { addUsage, createModelStreamTransformer, emptyUsage, fromV4Usage } from '@vico/stream';

// 用量累加 / 换算（UsageMetrics）
const usage = addUsage(emptyUsage(), fromV4Usage(v4Usage));

// provider V4 流 → 引擎 ChunkType 流
const chunkStream = modelStream.pipeThrough(createModelStreamTransformer(runId));
```

`stream-parts.ts` 另有一组构件助手（`createToolCall`、`toolResultPart`、`toolApprovalRequestPart`、
`toolApprovalResponsePart`、`startStepPart`、`finishStepPart`、`finishPart` 等），供引擎自己拼装 chunk。

## 相关文档

- [AI SDK 流式 chunk 协议](../../docs/insights/ai-sdk-stream-chunk-protocols.md)
