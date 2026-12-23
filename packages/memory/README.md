# @vico/memory

记忆层与会话历史：会话历史 + 语义 / 情景 / 程序三层记忆，统一由 `MemoryStore` 装配。

| 层 | 实现 | 说明 |
|---|---|---|
| `conversation` | `ConversationHistoryMemory` | 会话历史：最新摘要前置 + 其余非归档消息（按 turn 组织） |
| `semantic` | `FileSemanticMemory` / `LibSqlSemanticMemory` / `MysqlSemanticMemory` | 语义记忆：模板驱动的用户事实（Markdown），LLM 自主更新 |
| `episodic` | `VectorEpisodicRecall` | 情景记忆：向量检索历史片段，需 embedder + vectorStore |
| `procedural` | — | 程序记忆：接口已定，暂无实现（预留） |

## 快速使用

```ts
import { MemoryStore, ConversationHistoryMemory, FileSemanticMemory } from '@vico/memory';
import { InMemoryThreadStore } from '@vico/thread';

const thread = new InMemoryThreadStore();
const memory = new MemoryStore({
  // 会话历史：摘要 + 其余非归档消息
  conversation: new ConversationHistoryMemory(thread),
  // 语义记忆：每个 userId 一个 Markdown 文件
  semantic: new FileSemanticMemory({ dir: './data/memory' }),
});

// 语义记忆的读写都要带 context（agentId 必填，workspace 可选）
await memory.semantic?.set('user-1', '# 用户画像\n偏好中文回复', { agentId: 'agent-1' });
const profile = await memory.semantic?.get('user-1', { agentId: 'agent-1' });
```

## 相关文档

- [memory 术语重命名](../../docs/insights/memory-terminology-rename.md)
