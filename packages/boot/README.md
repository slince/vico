# @vico/boot

Vico **Agent Framework** 启动层：把 framework 的「配置定义」与「启动流程」沉淀成约定俗成的写法。

- 依赖 `@vico/di`（工厂 Provider + 配置加载 + ServiceProvider 两阶段启动）
- 配置按领域拆分为多段 zod schema，内置默认值唯一来源是 `src/config/default.config.yaml`
- 领域逻辑以 `ServiceProvider` 形式组织：`register` 只绑定依赖，`boot` 执行初始化副作用
- 默认装配 framework 核心依赖（`storage` 配置段驱动 thread/checkpoint/vector store 后端，
  默认内存实现；embedder/memory/tools/mcp 由配置驱动）

> **边界**：只涵盖 framework 自身能力（`packages/` 下各子包）。应用层专属功能
> （HTTP 服务、认证、数据库连接、文件存储/上传等）不在本包内，由使用方通过 `setup` 扩展。

## 目录结构

```
src/
├── config/
│   ├── schemas/             # 12 个配置段 zod schema（按领域拆分，字段级 .default() 兜底）
│   │   └── index.ts         # 聚合导出
│   ├── default.config.yaml  # 内置默认配置（默认值唯一来源）
│   ├── keys.ts              # VicoConfigKeys（段名 → schema 类型）
│   └── types.ts             # VicoConfig（各段 z.infer 合并）
├── tokens.ts                # VicoTokens（token 名 → 实例类型）+ 三个服务标签 + 容器/provider 类型别名
├── lib/
│   ├── build-tools.ts       # 工具装配（内置 + fs + shell + 浏览器 + 记忆 + 应用层工具 + MCP）
│   └── build-skills.ts      # Skill 装配（scan_paths + 打标签的自定义 loader）
├── providers/               # 领域 provider（register 绑定 + boot 副作用）
│   ├── logger-provider.ts
│   ├── skills-provider.ts
│   ├── memory-provider.ts   # thread / checkpoint / vectorStore / embedder / memory
│   ├── agent-provider.ts    # agentRuntime
│   ├── fs-provider.ts       # fs 段 + workspace / filesystem token
│   ├── bash-provider.ts     # bash 段 + shellTool（backend: local/ssh）
│   ├── mcp-provider.ts      # mcp 段 + MCP 连接池
│   ├── tool-provider.ts     # tools 注册表装配
│   └── config-provider.ts   # 无对应服务的配置段（model / tool）
├── bootstrap.ts             # createVicoContainer / vicoProviders
└── index.ts                 # 导出
```

## 用法

```ts
import { createVicoContainer } from '@vico/boot';

// 1. 创建容器：注册 framework providers → setup 扩展 → 加载配置（此时已冻结，尚未 boot）
const c = await createVicoContainer({
  configPath: './vico.config.yaml',
  setup: (c) => {
    c.register('db', () => drizzle(...));       // 持久化后端所需的连接
    c.register('client', () => chromaClient);   // 向量后端所需的客户端
  },
});

// 2. 启动：按声明顺序执行各 provider 的 boot
await c.boot();

c.get('agentRuntime');          // AgentRuntime（LRU 缓存）
c.get('thread');                // ThreadStore（默认 memory 后端）
c.get('checkpointStore');       // CheckpointStore（默认 memory 后端）
c.get('tools');                 // ToolRegistry（内置 + fs + shell + 浏览器 + 记忆 + MCP + 应用层）
await c.resolve('skills');      // SkillRegistry（异步扫描 scan_paths）
```

持久化后端通过 `storage` 配置段选择：

```yaml
storage:
  thread: libsql        # memory | libsql | mysql
  checkpoint: libsql
  vector: chroma        # memory | libsql | chroma
  db_service: db        # 连接 token 名（service id），默认 db
  client_service: client # 向量客户端 token 名，默认 client
```

boot 只按配置选择实现、不自行建立连接；连接由使用方在 `setup` 里注入。

## 约定

### 配置

- 12 段 schema：`agent` / `logger` / `skills` / `memory` / `model` / `rag` / `tool` / `mcp` /
  `fs` / `bash` / `checkpoint` / `storage`，由各 provider 在 register 阶段 `registerConfig` 声明。
- 默认值**只写在 `default.config.yaml`**，schema 的 `.default()` 仅兜底段内字段缺失，避免两处双写。
- 加载顺序：内置默认 → 用户 `configPath`（后加载同名段整段覆盖先加载）。
- 使用方扩展应用层配置：在 `setup` 里 `registerConfig('server', serverSchema)`，与 framework 段共存。

### Provider

每个领域一个 `ServiceProvider` 对象，遵循两阶段：

1. `register`：只做绑定（`register` / `registerConfig`），不实例化、不做副作用；
2. `boot`（可选）：所有 provider 注册完成后按声明顺序调用，此时可安全 get 依赖、执行异步初始化。

`vicoProviders` 的注册顺序即依赖拓扑：

```
logger → skills → thread/checkpointStore/vectorStore → embedder → memory
       → events → agentRuntime → fs（workspace + filesystem）→ bash（shellTool）
       → mcp（连接池）→ tools（fs + shell + memory + skills + MCP + 应用层工具）→ configProvider
```

### 服务标签

| 标签 | 常量 | 用途 |
|---|---|---|
| `skill.loader` | `SKILL_LOADER_TAG` | 追加自定义 `SkillLoader`，与 `skills.scan_paths` 扫描结果合并 |
| `agent.tool` | `AGENT_TOOL_TAG` | 追加应用层工具，附在内置/fs/shell/浏览器/记忆工具之后 |
| `tool.loader` | `TOOL_LOADER_TAG` | 追加动态 `ToolLoader`（如 MCP），每个 turn 可重新解析 |

### 默认装配

- `thread` / `checkpointStore` / `vectorStore`：后端由 `storage` 段驱动，默认均为 `memory`。
- `checkpointPurge`：checkpoint 版本链 TTL 清理器（后台定时清理）。
- `embedder`：由 `rag.embedder` 驱动；`"none"` 禁用（值为 `undefined`），episodic 记忆随之停用。
- `memory`：`conversation`（会话历史）+ `episodic`（embedder 可用时启用）+ `semantic`（可选持久化实现）。
- `skills`：`SkillRegistry`（`scan_paths` 扫描 + 打 `skill.loader` 标签的 loader），需 `resolve`。
- `workspace`：默认工作空间，`fs.base_path` 展开 `~` 并解析为绝对路径。
- `filesystem`：`fs.filesystem_backend` 驱动（当前仅 `local`），并附 `fsToolSelectionProcessor` 上下文处理器。
- `shellTool`：`bash.backend` 为 `local` 时按主机自动选 bash/pwsh，`ssh` 时经 `SshCommandExecutor` 远端执行。
- `tools`：`ToolRegistry`，装配内置 + fs + shell + 浏览器 + 记忆 + skill + MCP + 应用层工具。
- `mcp`：`mcp.enabled` 为 false 或 server 清单为空时为 `undefined`；单个 server 失败只标红、不阻塞启动。
- `agentRuntime`：`AgentRuntime`，按 userId/agentId LRU 缓存 Agent 实例。

## 迁移 server（后续）

把 `vico/server` 的 framework 相关装配迁移进来，应用层专属装配留在 server：

- `config.ts` 的 framework 段 → `config/schemas/` + `default.config.yaml`（已就绪）
- `vico.ts` 的 `Vico` 类（已 `@deprecated`）→ `agent-provider.ts` 的 `agentRuntime`
- `memory-setup.ts` / `embedder.ts` → `memory-provider.ts`
- skill 扫描加载 → `skills-provider.ts`
- server 保留：`server`/`auth`/`database`/`upload` 配置段、`app.ts` + `serve`
