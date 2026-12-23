# @vico/checkpoint

检查点（断点续传）。

定义 `CheckpointStore` 版本树端口与 Checkpoint 快照模型，提供内存实现；支持 turn 中断后从检查点恢复
（含审批待办、暂停项），以及跨 turn 的 `fork`。

## 快速使用

```ts
import { MemoryCheckpointStore } from '@vico/checkpoint';

const store = new MemoryCheckpointStore();

// turn 开始时创建初始版本（version=1、parentId=null、nextStepIndex=0、nextAction=model）
const ckpt = await store.create('turn-1', 'thread-1');

// 追加一个版本（patch 全字段覆盖最新快照，parentId 显式表达血缘）
await store.append(ckpt, {
  parentId: ckpt.id,
  nextStepIndex: 1,
  nextAction: 'model',
  decisions: [],
  approvedTools: [],
  pendingApprovalCalls: [],
  approvedCalls: [],
  deniedResults: [],
  lastMessageId: null,
  usage: {                                // UsageMetrics，字段可全为 undefined
    inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: undefined, text: undefined, reasoning: undefined },
  },
});

// 读取最新版本 / 指定版本 / 整棵版本树
const latest = await store.getLatest('turn-1');
const v1 = await store.getVersion('turn-1', 1);
const versions = await store.listVersions('turn-1');
```

`append` 的 patch 是**全字段**（不是增量）：`parentId`、`nextStepIndex`、`nextAction`、`decisions`、
`approvedTools`、`pendingApprovalCalls`、`approvedCalls`、`deniedResults`、`lastMessageId`、`usage`。

其他能力：`fork(sourceTurnId, version, newTurnId, newThreadId)` 把某版本快照复制成新 turn 的初始版本
（`parentId` 指向源版本），`deleteByTurn(turnId)` 删整棵版本树，`purgeExpired(ttlMs)` 按 TTL 清理；
`CheckpointPurge` 封装了「立即清一次 + 每小时周期清理」的后台定时器。
