# @vico/agent

Agent 编排核心。

Agent 运行时与默认 `LoopAgent` 实现：装配模型、工具、记忆、上下文处理器与检查点，驱动
「模型调用 → 工具执行」多轮循环，直到 turn 结束、暂停（审批）或失败。

## 快速使用

```ts
import { createAgent } from '@vico/agent';

const agent = await createAgent({
  id: 'demo',
  name: 'Demo Agent',
  systemPrompt: 'You are a helpful assistant.',
  model: { provider: 'openai', model: 'gpt-4o', apiKey: process.env.OPENAI_API_KEY! },
  maxSteps: 5,
  workspace: process.cwd(),        // 工具执行的默认工作目录
});

// 订阅 turn 生命周期（只有 turn.start / turn.end；step 边界走输出流的 start-step / finish-step part）
agent.on('turn.start', ({ turn }) => console.log('start', turn.id));
agent.on('turn.end', ({ turn }) => console.log('end', turn.status));

const thread = await agent.createThread({ title: '新会话', userId: 'user-1' });

// 方式一：非流式
const result = await agent.invoke('Hello', { thread });

// 方式二：流式 —— 拿 ChunkType 流自己转发，result() 取最终结果
const output = await agent.stream('Hello', { thread });
for await (const chunk of output.stream as any) send(chunk);   // 或交给 chunkSSEResponse
const final = await output.result();
```

`invoke` / `stream` 的第二个参数是 `RunOptions`，`thread` 必传（`agent.createThread()` 得到），
其余可选：`runId`、`reasoning`、`model`（仅切模型名，provider/key 沿用 agent 配置）、
`approvalMode`、`signal`。

## 装配默认值

`createAgent` 不传时给的默认：`thread` 用内存 `ThreadStore`，`memory` 用 `MemoryStore({conversation})`，
`skills` / `tools` 传数组会被包成对应 `Registry`（传注册表则沿用其 loader 状态），
`events` 用 `MittEventRecorder`。`compaction` 不传则不构造 compactor（自动压缩关闭）。

## 接口要点

- `agent.tools` / `agent.skills` 是注册表本体，每轮 fork 视图；`agent.memory` / `agent.thread` 是存储端口。
- `agent.compactThread(threadId, signal?)` 主动压缩会话（忽略阈值，压缩除最近保留 turn 外的全部已完成 turn），
  无可压缩区间返回 `null`。
- `TurnOutput`：`stream`（`ReadableStream<ChunkType>`）、`result()`（永不 reject 的 `TurnResult`）、`abort()`。
  `result()` 在流未被消费时会主动消费一次以驱动产出，已被消费则等待其读完。
