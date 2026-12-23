# @vico/context

上下文洋葱模型处理器。

按优先级组合多个 `ContextProcessor`（系统提示词、Skill、记忆、工作区工具选择等），把 Agent 运行时上下文
装配成最终模型请求。处理器读写同一个可变的 `ModelRequestContext`，洋葱按 `priority` 升序执行。

## 快速使用

```ts
import { Pipeline } from '@vico/utils';
import { ModelRequestContext, SystemPromptProcessor } from '@vico/context';

// 可变上下文，穿过洋葱各层（session 必传：消息 turnId 的来源）
const ctx = new ModelRequestContext({
  agent: {
    id: 'a1',
    name: 'Demo',
    systemPrompt: 'You are helpful.',
    temperature: 0.7,
    maxSteps: 10,
  },
  session: { thread, turn },      // TurnSession：线程 + 本轮 turn
  userMessages: [{ id: 'm1', turnId: 't1', role: 'user', content: 'Hello' }],
});

// 洋葱管道：execute 按 priority 升序执行
const pipeline = new Pipeline().use(new SystemPromptProcessor());
await pipeline.execute(ctx);

ctx.systemPrompt.registerSection('workspace', '你可以使用工作区工具。');

// 读取装配结果
const system = ctx.systemPrompt.render();
const tools = ctx.tools.list();
```

## 内置处理器

| 处理器 | 作用 |
|---|---|
| `SystemPromptProcessor` | 渲染 `systemPrompt` 各 section 为最终系统提示词 |
| `SkillProcessor` | 注入当前可用 Skill 的索引/说明 |
| `MemoryProcessor` | 注入语义记忆与相关情景记忆 |
| `FsToolSelectionProcessor`（在 `@vico/fs-tool`） | 按工作区文件状态动态裁剪文件系统工具 |

`ToolRegistry` 也由本包转出，`ctx.tools` 即该注册表；处理器可增删改查其中的工具。
