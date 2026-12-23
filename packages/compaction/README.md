# @vico/compaction

上下文压缩。

在上下文逼近 token 上限时，把已完结的 turn 归档成结构化摘要（摘要消息挂到线程上，作为后续上下文的前导），
并提供 token 估算、超限错误识别与压缩配置解析。

## 快速使用

```ts
import { ModelContextCompactor, isContextOverflowError } from '@vico/compaction';

const compactor = new ModelContextCompactor({
  thread: threadStore,          // @vico/thread 的 ThreadStore
  modelConfig: {                // 用于取 contextWindow / 解析摘要模型
    provider: 'openai',
    model: 'gpt-4o',
    apiKey: process.env.OPENAI_API_KEY!,
    contextWindow: 128000,      // pressure 触发时必填
    maxOutputTokens: 4096,
  },
  maxTokens: 4096,              // 预留的 completion 额度
  settings: { auto: true, thresholdRatio: 0.8 },
});

// 自动判定：越过阈值且有可归档区间时压缩，否则返回 null
const result = await compactor.compactIfNeeded(
  { messages, session: { thread, turn }, modelClient, signal },
  'ratio',                      // RetainPolicy: 'ratio' | 'none' | 'last-turn'
);

// 主动压缩（忽略阈值，压缩除最近保留 turn 外的全部已完成 turn）
await compactor.compactNow(thread, messages, modelClient, signal);

// 模型上下文超限错误检测
if (isContextOverflowError(err)) { /* ... */ }
```

`settings` 可配：`auto`（自动压缩开关）、`thresholdRatio`、`headroomTokens`、`retainRatio`、
`retainTokens`、`summarizationProvider` / `summarizationModel`（摘要用独立模型）、`maxTokens`。

## 相关文档

- [context-compaction 实现说明](../../docs/insights/context-compaction-实现说明.md)
