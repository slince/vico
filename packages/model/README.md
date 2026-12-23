# @vico/model

模型接入层：语言模型工厂、ModelClient、消息工具。

统一 Anthropic / OpenAI 及 OpenAI 兼容 provider，为上层提供 `createLanguageModel` 工厂与 `ModelClient` 抽象。
支持的 `provider`：`anthropic`、`openai`、`deepseek`、`qwen`、`custom`（后三者经 `openai-compatible`，
可自定义 `baseUrl`）。

## 快速使用

```ts
import { createLanguageModel, ModelClient } from '@vico/model';

// 1. 按配置解析 LanguageModelV4
const model = createLanguageModel({
  provider: 'openai',
  model: 'gpt-4o',
  apiKey: process.env.OPENAI_API_KEY!,
  maxOutputTokens: 4096,
});

// 2. 包装为 ModelClient 发起流式调用
const client = new ModelClient(model);
const result = await client.stream({
  system: 'You are a helpful assistant.',
  messages: [{ role: 'user', content: 'Hello' }],
  tools: myTools, // @vico/tool 的 Tool[]，内部转为 provider 工具格式
});

// 3. 消费：stream 是 provider 原生 V4 流；下面的读取器在流被消费完后 resolve
const chunkStream = result.stream;
const text = await result.text();               // 完整文本
const toolCalls = await result.toolCalls();     // 工具调用（args 已解析）
const final = await result.result();            // 文本 / 推理 / 工具调用 / 用量 / 错误
```

`stream()` 返回的四个读取器（`text` / `reasoning` / `toolCalls` / `result`）都基于同一份累积结果，
无论流由谁消费，消费完毕后都会 resolve，可重复调用。

## 相关文档

- [模型设置说明](../../docs/insights/model-settings-advanced-options.md)
