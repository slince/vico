# @vico/types

跨包共享的基础数据契约（零内部依赖的叶子包）：token 用量、会话级放行信号常量。

包里只有两样东西：

| 导出 | 说明 |
|---|---|
| `UsageMetrics` | 单次模型调用的用量明细（对齐 provider V4 usage，不含 raw） |
| `SESSION_SCOPE_REASON` | 工具审批用于标记「始终允许（session 级）」的 `reason` 约定值 |

工具 / 消息 / 线程的类型（`Tool`、`ToolCall`、`ThreadStore`、`ModelMessage` 等）仍在各自包里，
不在本包——本包只放「多个包都要用、但谁都不该依赖谁」的最小契约。

## 快速使用

```ts
import { SESSION_SCOPE_REASON, type UsageMetrics } from '@vico/types';

// 单次模型调用用量明细（字段可能为 undefined：provider 未上报时）
const usage: UsageMetrics = {
  inputTokens: { total: 120, noCache: 80, cacheRead: 40, cacheWrite: 0 },
  outputTokens: { total: 60, text: 40, reasoning: 20 },
};

// 客户端点「始终允许」时把审批 reason 置为该值；服务端识别后转 scope: 'session' 并剥离
const approvalReason = SESSION_SCOPE_REASON;
```

## 为什么 `SESSION_SCOPE_REASON` 放在这里

它原本定义在 `@vico/tool`，而 `@vico/model` 也要用它（换算审批响应），于是形成
`model → tool → thread → model` 的包依赖环。该常量本身是跨端协议约定、不依赖任何类型，
下沉到本叶子包后运行时依赖变成 `model / tool / thread → types`，环被切断；`@vico/tool`
仍原样转发它，既有 `from '@vico/tool'` 的调用点不受影响。
