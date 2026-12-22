# Vico 架构说明

> 校准时间：2026-12-22。本文档只描述**当前代码**。历史设计稿见 `docs/feature/`，按模块的实现说明与决策记录见 `docs/insights/`。

## 一、系统全景

```
┌──────────────────────────────────────────────────────────────────────┐
│  前端 vico/web（React 19 + Vite）                                     │
│  对话工作台 │ Agent 对话 │ 应用中心 │ 定时任务 │ 知识库 │ 设置 │ 登录    │
└───────────────┬──────────────────────────────────────────────────────┘
                │ REST /api/v1/*   SSE POST /api/v1/chat   WS 终端
                ▼
┌──────────────────────────────────────────────────────────────────────┐
│  vico/server（Hono 4，:3001）                                         │
│  中间件：CORS → 路径差异化限流 → session 注入 → Auth Guard → 路由        │
│  19 个路由模块：agents skills knowledge models users dashboard chat     │
│  threads exec-approvals observability fs agent-home-fs providers        │
│  terminal apps scheduled-tasks voice cards + ws/terminal                │
└───────────────┬──────────────────────────────────────────────────────┘
                │ 容器解析（getContainer）
                ▼
┌──────────────────────────────────────────────────────────────────────┐
│  应用层服务（src/services、src/chat、src/apps、src/cards、…）            │
│  AgentFactory → AgentRuntime（LRU）→ AgentLoop                          │
└───────────────┬──────────────────────────────────────────────────────┘
                │ @vico/boot 装配（provider + token）
                ▼
┌──────────────────────────────────────────────────────────────────────┐
│  框架层 packages/*                                                    │
│  context（洋葱处理器）→ model（AI SDK 7）→ stream（引擎 Chunk）           │
│  tool / skill / memory / rag / thread / checkpoint / compaction         │
│  stream-ag-ui（Chunk → ag-ui 事件）                                     │
└───────────────┬──────────────────────────────────────────────────────┘
                ▼
┌──────────────────────────────────────────────────────────────────────┐
│  持久化 Drizzle ORM：libsql/SQLite（默认，WAL）或 MySQL                   │
│  向量：libsql F32_BLOB / Chroma / 内存                                   │
└──────────────────────────────────────────────────────────────────────┘
```

## 二、分层与包职责

依赖方向单向：**基础 → 领域 → 编排 → 装配 → 应用**。value import 不得反向，也不允许运行时循环（`pnpm-workspace.yaml` 已说明无需 `ignoreWorkspaceCycles` 放行）。

| 层 | 包 | 职责 |
|---|---|---|
| 基础 | `@vico/types` | 跨包共享数据契约（零内部依赖的叶子包），如 TokenUsage |
| | `@vico/utils` | 栈、按键互斥锁、Map 合并、洋葱 `compose`/`Pipeline`、workspace 路径解析 |
| | `@vico/di` | 轻量类型安全 DI 容器：工厂 provider、`registerConfig`/`load`、两阶段启动（ServiceProvider + bootstrap） |
| | `@vico/events` | 事件记录与广播（mitt），`TurnEvent` |
| | `@vico/fs` | 文件系统抽象层（本地实现） |
| 能力 | `@vico/bash` / `bash-ssh` | 命令解析/策略/执行抽象；SSH 远端执行适配 |
| | `@vico/terminal` | 终端会话管理（回放复用、派生 shell） |
| | `@vico/model` | 模型接入：provider 工厂、客户端、消息工具 |
| | `@vico/stream` / `stream-wire` | 引擎 Chunk 协议、流解析、用量计量 |
| | `@vico/stream-ag-ui` | 引擎 Chunk ↔ ag-ui 事件、ag-ui ↔ ModelMessage、SSE 编码 |
| 领域 | `@vico/tool` | 工具框架：`Tool` 契约、`ToolRegistry`、`ToolExecutor`、策略、storm breaker |
| | `@vico/fs-tool` / `bash-tool` / `browser-tool` | 文件工具组、shell 工具、Playwright 浏览器工具 |
| | `@vico/skill` | Skill 加载（`SKILL.md`）、注册表、`skill_list`/`skill_read` 工具 |
| | `@vico/memory` | 三层记忆契约与实现：会话历史、情节记忆、语义记忆 |
| | `@vico/memory-libsql` / `memory-mysql` | 语义记忆持久化实现 |
| | `@vico/rag` / `rag-libsql` / `rag-chroma` | 分块/嵌入/检索契约；libsql 与 Chroma 向量存储 |
| | `@vico/thread` / `thread-libsql` / `thread-mysql` | 线程/轮次/消息存储契约与持久化实现 |
| | `@vico/checkpoint` + `-libsql`/`-mysql` | 检查点版本链与 TTL 清理 |
| | `@vico/context` | 上下文洋葱模型：`ModelRequestContext`、`ContextProcessor`、系统提示词/技能/记忆处理器 |
| | `@vico/compaction` | 上下文压缩：`ModelContextCompactor`、`RetainPolicy`、溢出检测 |
| | `@vico/voice` + `voice-openai`/`voice-minimax`/`voice-volcengine` | 语音契约 + 三家 TTS/ASR 实现 |
| 编排 | `@vico/agent` | `AgentRuntime`、`createAgent`、`AgentLoop`、`TurnOutput`、子 Agent 委托 |
| 装配 | `@vico/boot` | 10+ 个配置段 zod schema、默认配置、领域 provider、`buildTools`/`buildSkills`、`bootstrap` |
| 应用 | `vico/server`、`vico/web` | HTTP/WS 服务与前端；数据库连接、认证、上传等应用专属能力 |
| 前端运行时 | `@vico/assistant-ui-runtime` | assistant-ui 运行时封装 |

## 三、启动与依赖注入

### 3.1 启动序列（`vico/server/src/index.ts`）

```
bootstrap()                     # 应用层：迁移 → seed → 建表 → 清理定时器；同时装配框架容器
  └─ createVicoContainer()      # @vico/boot：配置加载 → framework providers
getContainer()                  # 应用容器（含 server 自有服务）
startScheduler(logger)          # 定时任务调度器（30s 轮询）
serve({ fetch, websocket })     # @hono/node-server，websocket 交给 ws 的 WebSocketServer
```

进程级兜底：`unhandledRejection` 只记录不退出（多会话并行下，一个游离 promise 不应带走整个服务）。

### 3.2 容器与配置

- 框架 token 映射：`packages/boot/src/tokens.ts`（logger、events、thread、checkpointStore、memory、skills、workspace、filesystem、shellTool、tools、agentRuntime、db、client…）
- 应用层 provider：`vico/server/src/providers/services-provider.ts`，把各 Manager 与 AgentFactory 按依赖拓扑懒绑定；所有服务类**构造注入**，不再有模块级单例。
- 配置四段式：`zod schema`（`packages/boot/src/config/schemas/`）→ `default.config.yaml` → `server.config.yaml` → `getConfig('段名')`。
  配置段：`agent` / `skills` / `memory` / `model` / `rag` / `tool` / `fs` / `bash` / `checkpoint` / `storage` / `logger`，应用层另有 `server` / `auth` / `database` / `apps` / `cards` / `chat` / `upload`。

## 四、Agent 运行时

```
getAgent(agentId)                         # src/agent/get-agent.ts：薄封装
  └─ AgentFactory.create(agentId)         # src/lib/agent-factory.ts
       ├─ DB 查 agents 行 → AgentConfig（模型、温度、maxSteps、上下文窗口/压缩、workspace…）
       ├─ 装配技能：环境级 skillRegistry + 个人技能（~/vico/agents/{id}/skills）
       ├─ 装配工具：内置工具 + fs/bash/browser + 服务端应用工具（标签 agent.tool）；审批模式由前端每次请求下发
       ├─ 装配上下文处理器：系统提示词 / 技能 / 记忆 / 文件工具选择（标签 agent.context-processor）
       └─ createAgent(config) → AgentRuntime 登记（LRU 缓存，agent.max_cached）
```

- `AgentRuntime` 按 agentId 缓存 Agent 实例，并在配置变更后失效。
- `AgentLoop` 负责多步循环：模型调用 → 工具调用 → 再调用，直到产出 `TurnOutput`。
- **子 Agent 委托**：`packages/agent/src/tools/delegate-tool.ts`，子 Agent 继承部分配置、使用受限工具集。

## 五、上下文装配与压缩

### 5.1 洋葱模型（`@vico/context`）

`ContextProcessor` 按 `Priority` 依次改写 `ModelRequestContext`：

| 处理器 | 作用 |
|---|---|
| `SystemPromptProcessor` | 写入 Agent 的 system prompt，并用 `PromptSectionBuilder` 组织分段 |
| `SkillProcessor` | 注入技能说明（名称/描述/何时使用），引导模型用 `skill_read` 读取正文 |
| `MemoryProcessor` | 注入语义记忆 + 情节召回 |
| `fsToolSelectionProcessor` | 按会话/工作区情况决定文件工具组是否启用 |

### 5.2 上下文压缩（`@vico/compaction`）

- `ModelContextCompactor` 在接近窗口上限时介入（`memory.compaction.threshold_ratio`，默认 0.8），配合 `headroom_tokens`（65536）。
- `RetainPolicy` 统一决定保留量（`retain_ratio`），不再按「触发方式」分叉；手动压缩同样按保留策略执行（保留最近一轮）。
- `isContextOverflowError()` 识别 provider 溢出错误并触发压缩后重试。

### 5.3 检查点（`@vico/checkpoint`）

每个 turn 可产出检查点，形成版本链，支持回溯；`checkpoint.ttl_days` 到期由 `checkpointPurge` 后台清理。

## 六、流协议

```
AgentLoop
  └─ 引擎 Chunk（@vico/stream）：text_delta / reasoning_delta / tool_input_delta /
     tool_call / tool_result / tool_error / tool_approval_request / file / source / custom …
       └─ chunk-to-agui（@vico/stream-ag-ui）→ ag-ui 事件 + TokenUsage
            └─ aguiSSEResponse → SSE（text/event-stream）
                 └─ 前端 @assistant-ui/react-ag-ui 消费
```

反向：`aguiMessagesToModelMessages` / `resumeToModelMessages` 把前端消息（含审批响应、断点续传）还原成本轮 `ModelMessage[]`。

## 七、工具系统（`@vico/tool`）

### 7.1 契约

```ts
interface Tool {
  name; description; inputSchema;
  kind: 'readonly' | 'mutation';
  policy: 'auto' | 'always' | 'never';
  tags?: ('requires-workspace' | 'agent.tool' | …)[];
  execute(args, ctx): Promise<ToolResult>;
}
```

- **审批**：`ApprovalMode` = `approve-all` / `readonly` / `workspace` / `full-access`；需要审批时产生 `tool_approval_request`，落 `exec_approvals` 表，前端或 `/api/v1/exec-approvals/:id/resolve` 决议；会话内「本次会话总是允许」记在 `Thread.approvedTools`（`SessionApprovedTool`）。
- **工具注册表**：`ToolRegistry` 汇总内置、fs、shell、browser、记忆工具，以及带 `agent.tool` 标签的应用层工具和 `tool.loader` 动态加载器。
- **风暴熔断**：`storm-breaker.ts` 抑制同一工具的重复空转调用。

### 7.2 现有工具

| 来源 | 工具 |
|---|---|
| `@vico/tool` builtin | `todo_write`（任务清单）、`web_fetch`（HTTP 抓取）、`ask_user`（向用户提问） |
| `@vico/fs-tool` | `read` `write` `edit` `glob` `grep`（`edit` 为精确字符串替换，含行号上下文展示） |
| `@vico/bash-tool` | `bash` / `pwsh`（`bash.backend` = local 或 ssh；Windows 下自动探测 Git Bash / PowerShell） |
| `@vico/browser-tool` | `browser_navigate` `browser_snapshot` `browser_click`（Playwright） |
| `@vico/memory` | `update_semantic_memory` |
| `@vico/skill` | `skill_list` `skill_read` |
| `@vico/agent` | `delegate`（子 Agent） |
| `vico/server` | `create_agent` `list_agents` `create_scheduled_task` `list_scheduled_tasks` `weather` |

**路径语义**（`@vico/utils/workspace-path.ts`）：`resolveToolPath(workspace, path)` — 相对路径基于 workspace 解析，绝对路径（含 `~`）直接放行；`displayPath` 在 workspace 内显示相对路径。设计上**不做 workspace 收容**（旧的 `resolveWorkspacePath` 已标记 deprecated）。

## 八、技能系统（`@vico/skill`）

- **格式**：一个目录一个技能，核心是 `SKILL.md`（YAML frontmatter：`name`、`description` 等，`name` 限 1–64 位小写字母/数字/连字符），可带 `references/`（参考文档）与 `scripts/`（脚本）。
- **扫描**：`skills.scan_paths`（默认 `../skills`、`~/vico/skills`），`compatible: true` 兼容兼容性目录约定。
- **个人技能**：每个 Agent 有独立目录 `~/vico/agents/{agent-id}/skills/`（见 `src/agent/agent-home.ts`），与全局技能合并成同一个注册表视图。
- **注入方式**：提示词里只放技能名与描述，正文由模型通过 `skill_read` 按需读取（渐进式披露，省 token）。
- **内置技能**（`vico/skills/`）：`card-creator`、`light-app-creator`、`employee-mgmt`、`quotation-generator`。前两者带 `scripts/`，可产出卡片与轻应用。

## 九、记忆系统（`@vico/memory`）

三层契约（`MemoryStore`）：

| 层 | 实现 | 说明 |
|---|---|---|
| 会话历史 | `ConversationHistoryMemory` | 当前线程历史 + 压缩摘要 |
| 情节记忆 | `VectorEpisodicRecall` | 向量召回历史对话片段（`EPISODIC_INDEX_NAME`） |
| 语义记忆 | `FileSemanticMemory` | 结构化「关于用户/项目的事实」文档，由 `update_semantic_memory` 工具维护；模板见 `DEFAULT_SEMANTIC_MEMORY_TEMPLATE` |

- 持久化后端由 `storage` 配置段选择：`memory`（进程内）/ `libsql` / `mysql`。
- Agent 个人记忆文件位于 `~/vico/agents/{agent-id}/memory/`。

## 十、知识与 RAG

```
上传（本地文件 / URL 导入）
  → StorageManager（files-sdk：本地磁盘或 S3 兼容存储，路径 {kbName}/YYYY/MM/DD/{uuid}-{filename}）
  → Document 记录（documents 表，状态 pending→parsing→indexing→ready/error，file_hash 去重）
  → 解析（pdf-parse / mammoth(docx) / 文本）
  → 分块（rag.chunk_size 默认 512，overlap 64）
  → 嵌入（rag.embedder，默认 "none" 即仅关键词；可配向量化）
  → 向量存储（libsql F32_BLOB 或 Chroma）
  → 检索（retrieval_top_k 默认 5）注入对话上下文
```

- 知识库支持文件夹层级（`documents.parent_id`）、标签、重新索引、块级删除、下载与预览。
- Agent 与知识库为多对多绑定（`agent_knowledge_bases`）。

## 十一、线程、轮次与断线保活

- **数据模型**：`threads`（会话）→ `turns`（一轮执行，含状态/用量）→ `thread_messages`（消息）；`agent_main_threads` 记录每个 Agent 的主对话；`thread_titles`（表名 `vico_threads`）提供标题视图。
- **ThreadStore** 契约在 `@vico/thread`，持久化实现 `thread-libsql` / `thread-mysql`（MySQL 侧自动建表）。
- **断线保活**（`src/chat/run-registry.ts`）：run 的中断信号不取 HTTP 连接信号，而是由注册表持有 `AbortController`；SSE 断开仅停止转发，run 继续执行并落库（`chat.on_disconnect: detach`），前端回来按历史接口读回。只有 `POST /api/v1/runs/:runId/cancel` 会真正 abort，且校验归属用户。
- **线程工作区**：线程可绑定 workspace，文件浏览（`/api/v1/threads/:threadId/fs/*`）与终端都以此为准；未绑定 workspace 时终端拒绝启动。

## 十二、认证与用户

- better-auth（Session Cookie + `username` 插件），`/api/auth/*` 由 `auth.handler()` 处理。
- Session 中间件在每个请求注入 `user` / `session`（跳过 `/health` 与 `/api/auth/*`），路由用 `getAuthContext(c)` 取 `{ userId, role }`。
- `user.role` = `admin` / `user`；用户管理、模型管理按角色门控。
- 首次启动 `seed.ts` 创建默认管理员 `admin` / `admin123`。

## 十三、API 层

### 13.1 中间件层序（`src/app.ts`）

| 顺序 | 中间件 | 说明 |
|---|---|---|
| 1 | 错误处理 `app.onError`（非中间件，兜底） | 记录日志；`private` 模式回传 stack |
| 2 | CORS | `origin: *` + credentials（session cookie） |
| 3 | 限流 | 按 IP + 路径分桶：登录/注册 5 次/分，`/api/v1/chat` 30 次/分，其余 100 次/分；5 分钟清理过期桶 |
| 4 | `/health` | 免鉴权健康检查 |
| 5 | Session | 注入 `user` / `session` |
| 6 | Auth Guard | `/api/v1/*` 校验登录态 |

### 13.2 路由模块（`src/api/router.ts`）

`auth` `agents` `skills` `knowledge` `models` `users` `roles` `dashboard` `chat` `threads` `exec-approvals` `observability` `fs` `agent-home-fs` `providers` `terminal` `apps` `scheduled-tasks` `voice` `cards`；WebSocket 路由单独在 `src/api/ws/`，由 `app.ts` 用 `upgradeWebSocket` 注册（终端：`/api/v1/threads/:threadId/terminal/:terminalId`）。

关键端点：

| 端点 | 说明 |
|---|---|
| `POST /api/v1/chat` | SSE 流式对话 |
| `POST /api/v1/runs/:runId/cancel` | 显式取消 run |
| `GET/POST /api/v1/threads…` | 会话列表/详情/分页历史/标题 |
| `GET /api/v1/agents/:id/memory` | Agent 记忆 |
| `GET /api/v1/agents/:id/cards` | Agent Home 卡片实例数据 |
| `POST/GET /api/v1/knowledge-bases…` | 知识库、文档、文件夹、导入、预览 |
| `GET /api/v1/exec-approvals/pending`、`POST …/:id/resolve` | 命令审批 |
| `GET /api/v1/observability/*` | 统计与 trace |
| `POST /api/v1/apps/:id/{install,uninstall,enable,disable,build}` | 轻应用生命周期 |
| `/app-static/:appId/*` | 轻应用前端静态托管（iframe 用） |
| `GET /api/v1/cards/:id/bundle.js`、`/data` | 卡片前端包与数据 |
| `GET/PATCH /api/v1/scheduled-tasks…` | 定时任务 CRUD、暂停、立即运行、运行记录 |
| `GET/POST/PATCH/DELETE /api/v1/roles…` | 自定义角色 CRUD；被成员绑定的角色禁止删除 |
| `GET/POST/PATCH/DELETE /api/v1/users…` | 成员列表（带角色）、新增、编辑（姓名/邮箱/密码/角色）、删除；`GET /api/v1/auth/me` 返回可见权限 |

## 十四、数据表

**业务表（19 张，`src/db/schema.ts`）**

| 表 | 职责 |
|---|---|
| `model_configs` | LLM 模型配置（provider、model_name、api_key、base_url、is_default） |
| `agents` | Agent 定义（system_prompt、model、温度、审批模式、workspace、工具白名单等）；`owner_id`（NULL=系统全局）+ `is_shared` 控制归属可见性与管理权 |
| `knowledge_bases` / `documents` / `agent_knowledge_bases` | 知识库、文档（含 chunk_count、file_hash、状态、路径）、Agent↔KB 绑定 |
| `threads` / `turns` / `thread_messages` | 会话、轮次、消息 |
| `agent_main_threads` | Agent 主对话指针 |
| `vico_threads`（`thread_titles`） | 线程标题视图（供定时任务等 join） |
| `memory_entries` | 语义记忆条目（含向量） |
| `exec_approvals` | 命令/工具执行审批 |
| `light_apps` | 轻应用安装与启用状态 |
| `scheduled_tasks` / `scheduled_task_runs` | 定时任务定义与运行记录 |
| `conversations` / `messages` | **早期会话模型，已不被当前链路使用**，保留以兼容历史数据 |
| `roles` / `user_roles` | 自定义角色（菜单权限 JSON）与用户↔角色多对多关联；内建 admin 由 `user.role` 特判，不落此表 |

**认证表（4 张，`auth-schema.ts`，better-auth 管理）**：`user`（含 `role`）、`session`、`account`、`verification`。

## 十五、前端（`vico/web`）

### 15.1 路由（`src/router.tsx`）

| 路由 | 页面 | 说明 |
|---|---|---|
| `/login` | Login | better-auth 用户名密码登录 |
| `/dashboard` | Dashboard | 统计卡片、趋势、最近会话 |
| `/chat`、`/chat/:threadId` | Chat | 通用对话工作台（侧栏会话 + 文件浏览 + 终端） |
| `/agents/:id`、`/agents/:id/t/:threadId` | AgentChat | Agent 对话；配置、记忆、提示词、文件都在右侧面板 |
| `/apps`、`/apps/:appId` | AppCenter / LightApp | 轻应用中心与 iframe 运行页 |
| `/tasks`、`/tasks/:id` | ScheduledTasks | 定时任务列表与详情 |
| `/knowledge/:id` | KnowledgeDetail | 知识库详情（嵌在设置布局里） |
| `/settings?section=` | Settings | `general` / `users`（成员 + 角色 Tab）/ `models` / `threads` / `skills` / `knowledge` 分组，按权限过滤，deep-link |
| `*` | NotFound | 含已下线的 `/agents`、`/agents/:id/config` |

### 15.2 数据流

- REST 走 TanStack Query（staleTime 30s），列表变更用 `invalidateQueries`。
- 对话走 SSE：`src/api` 的流式请求工具 + assistant-ui runtime；工具调用卡片按工具名映射到 `src/tools/` 的专用渲染（read/edit/write/bash 等有专属运行态文案）。
- 会话状态用 zustand（`src/stores/`）。
- 组件状态覆盖：Skeleton / Empty / Error / Data 四态（`docs/react-best-practices.md`）。

## 十六、扩展面

### 16.1 轻应用（`src/apps`，协议见 `docs/light-apps.md`）

```
apps/<app-id>/
├── app.json          # id 必须等于目录名；frontend.dist / server.entry / dev.url
├── src/ + index.html # Vite 前端
├── server/index.js   # 可选：export default setup(subApp, ctx) → 挂到 /api/apps/<id>/*
└── dist/             # 构建产物，托管在 /app-static/<id>/
```

- 安装时若缺前端产物且 `apps.auto_build: true`，用 esbuild 自动构建一次（`build_timeout_ms` 默认 180s）。
- 应用数据自管：`ctx.dataDir = <apps.data_dir>/<appId>`，vico 不接管其数据库结构。
- 状态存 `light_apps` 表；只有「已安装 + 已启用」才能打开。

### 16.2 Agent Home 卡片（`src/cards`）

- 一个目录一张卡：`cards/<id>/card.json`（清单 + 配置字段 schema + 多语言文案）+ `web.tsx`（编译成 `bundle.js`）+ 可选 `server.ts`。
- 扫描路径 `cards.scan_paths`（仓库 `cards/`、`~/vico/cards/`），编译缓存 `.cache/cards`，热扫描。
- 宿主按 `card.json` 的字段定义自动生成配置表单。

### 16.3 定时任务（`src/scheduled`）

- `scheduled_tasks`：cron 表达式 + 投递方式（`new-thread` 新建会话 / `existing-thread` 投递到指定会话）+ 状态（active/paused）。
- 调度器进程内 30s 轮询「到点任务」，执行后写 `scheduled_task_runs`（关联 thread 与标题）。
- Agent 可通过 `create_scheduled_task` / `list_scheduled_tasks` 工具自建任务。

### 16.4 语音（`src/voice` + `@vico/voice*`）

- 契约层 `@vico/voice` 只定义形状；三家实现独立成包，server 的 `voice/registry.ts` **显式注册**（换厂商只改这一个文件，编译期即可发现缺包）。
- 模型解析在 `voice/model-resolver.ts`，配置经 `/api/v1/voice/config` 下发。

### 16.5 终端（`@vico/terminal` + ws）

- 会话按 `${threadId}:${terminalId}` 管理，断开后重连可回放；必须绑定 workspace 才能启动 shell。

## 十七、配置体系（`vico/server/server.config.yaml`）

| 段 | 关键项 |
|---|---|
| `server` | `port`（3001）、`deploy_mode`（private / saas） |
| `auth` | `session_expiry_days` |
| `database` | `url`（`file:./data/vico.db`）、`duckdb_url` |
| `skills` | `scan_paths`、`compatible` |
| `apps` | `scan_paths`、`data_dir`、`auto_build`、`build_timeout_ms` |
| `cards` | `scan_paths`、`cache_dir` |
| `memory` | `ltm_auto_extract`、`ltm_max_entries`、`semantic`、`compaction.{auto,threshold_ratio,headroom_tokens,retain_ratio,max_tokens}` |
| `chat` | `on_disconnect`（默认 `detach`） |
| `model` | `context_window`（默认 131072，供压缩判定） |
| `rag` | `chunk_size`、`chunk_overlap`、`retrieval_top_k`、`embedder` |
| `storage` | thread / checkpoint 后端（memory / libsql / mysql）、vector 后端（memory / libsql / chroma） |
| `fs` / `bash` | workspace 根路径、文件系统后端；shell 后端（local / ssh） |

支持 `${ENV_VAR}` 插值；框架默认值唯一来源是 `packages/boot/src/config/default.config.yaml`。

## 十八、关键设计决策

| 决策 | 原因 / 影响 |
|---|---|
| 自研框架替代 Mastra | Mastra 要求启动期注册 Agent、泛型与版本兼容负担重，无法支撑「DB 驱动动态创建 Agent」 |
| 框架 / 应用分离 | `packages/` 只放通用能力；HTTP、认证、DB 连接、上传由 `vico/server` 扩展，便于复用与测试 |
| 装配收敛到 boot | `buildTools`/`buildSkills` 从 agent 迁出，agent 只做编排；provider 反向依赖被消除 |
| 断线 detach | 切会话/刷新不打断执行，多会话可并行；显式 cancel 才停 |
| 渐进式技能披露 | 提示词只放名称与描述，正文按需 `skill_read`，控制上下文成本 |
| RetainPolicy 统一压缩 | 手动/自动压缩共用一套保留语义，避免两套阈值口径 |
| 契约包 + 多后端包 | thread/checkpoint/memory/rag 各后端可插拔，配置段一行切换 |
| 工具策略 + 审批模式 | `policy` × `ApprovalMode` 组合出「只读自动、写操作需批准、全权模式」等档位 |

## 十九、部署

| 模式 | 说明 |
|---|---|
| `private` | 单实例、单租户，错误详情回传 stack，便于自部署调试（当前主用） |
| `saas` | 预留：不回传内部错误细节，供多实例对外服务 |
