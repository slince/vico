# @vico/rag

RAG 核心能力：分块、嵌入、文档解析、检索管道、向量存储端口。

## 快速使用

```ts
import {
  RecursiveChunker,
  createEmbedder,
  DefaultRetrievalPipeline,
} from '@vico/rag';

// 1. 分块
const chunks = await new RecursiveChunker().chunk(longText, { size: 500, overlap: 50 });

// 2. 嵌入（仅 OpenAI 兼容协议：字符串 "openai/<model>" 或对象形式）
const embedder = createEmbedder({ provider: 'openai', apiKey: process.env.OPENAI_API_KEY });

// 3. 检索管道：query rewrite → embed → vector search → filter → dedup → rerank → format
const pipeline = new DefaultRetrievalPipeline({ embedder, vectorStore });
const results = await pipeline.search({
  indexName: 'kb-demo',
  query: '关键词',
  topK: 5,
  similarityThreshold: 0.6,
});
```

> **嵌入提供方**：只保留 `openai`（含任意 OpenAI 兼容网关，用 `baseUrl` 指过去）。
> 原来的 `fastembed` 本地 ONNX 实现已下线——它会把 `@huggingface/transformers` + `onnxruntime-node`
> （约 200MB 原生包）带进整条依赖链。需要本地推理时，单独起一个 OpenAI 兼容的嵌入服务接回来即可。

## 模块

| 目录 | 内容 |
|---|---|
| `chunking/` | `RecursiveChunker` / `SentenceChunker` / `MarkdownChunker` / `CodeChunker` |
| `embedding/` | `createEmbedder`、`OpenAIEmbedder` |
| `parsing/` | `DefaultParserRegistry` + text / markdown / pdf / docx / csv / html 解析器（pdf、docx 为可选 peer） |
| `retrieval/` | `DefaultRetrievalPipeline`、`DefaultQueryRewriter`、`dedup`、`formatResults` |
| `vector-store/` | `InMemoryVectorStore` |
| `tool/` | `createSearchTool`（检索工具，可挂到 Agent） |

## 相关文档

- [libsql-adapter 拆分](../../docs/insights/libsql-adapter-split.md)（VectorStore 端口的持久化实现）
