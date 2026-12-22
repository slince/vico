@AGENTS.md

# CLAUDE.md

## 项目概述

Vico 是一个**自研 AI Agent 平台**：底层是 `@vico/*` 框架（Agent 循环、上下文装配、工具、技能、记忆、流协议、持久化抽象），上层是 `vico/server`（Hono 应用：认证、对话、知识库、轻应用、卡片、定时任务、语音、终端）与 `vico/web`（React 管理台 / Agent 工作台）。

架构特征：

- **Agent 动态创建**：Agent 配置存 DB，运行时由 `AgentFactory` 装配、`AgentRuntime` 做 LRU 缓存，不依赖启动期注册。
- **依赖注入 + 启动层**：`@vico/di` 提供容器，`@vico/boot` 声明配置段、领域 provider，装配工具/技能并 bootstrap。
- **端口/适配器**：thread、checkpoint、memory、rag 都是「契约包 + 多种后端实现包」（memory / libsql / mysql / chroma）。
- **引擎流协议**：`@vico/stream` 定义引擎 Chunk，`@vico/stream-ag-ui` 转成 ag-ui 事件经 SSE 下发，前端用 `@assistant-ui/react-ag-ui` 消费。

> 历史背景：项目早期基于 Mastra 构建，现已完全迁移到自研框架，**代码与依赖中不再有 Mastra**。

## 技术栈

| 层 | 技术 |
|---|---|
| 包管理 / 构建 | pnpm 12（workspace + catalog）+ Turborepo，Node 22 |
| 后端 | TypeScript（ESM）、Hono 4、`@hono/node-server`、ws |
| Agent 框架 | 自研 `@vico/agent`；模型调用基于 Vercel AI SDK 7（`ai@7`） |
| 数据库 | Drizzle ORM 0.45；默认 libsql/SQLite（WAL），可选 MySQL |
| 向量检索 | libsql `F32_BLOB` / Chroma（`@vico/rag-libsql`、`@vico/rag-chroma`） |
| 认证 | better-auth 1.7（username 插件 + Session Cookie，`user.role` = admin/user） |
| 前端 | React 19、Vite 6、React Router 7、TanStack Query 5、zustand 5 |
| UI | Tailwind 4、shadcn/ui（radix-rhea / neutral / CSS 变量）、@base-ui/react、assistant-ui 0.15 |
| 校验 / 日志 / 测试 | zod 4、pino 10、vitest 4 |

## 仓库结构

```
packages/            # 框架（38 个 workspace 包）
├── types utils di events        # 基础：数据契约、工具函数、容器、事件
├── fs fs-tool bash bash-ssh bash-tool browser-tool terminal
├── tool skill                   # 工具/技能框架与内置工具
├── model stream stream-ag-ui stream-wire
├── thread(-libsql/-mysql) checkpoint(-libsql/-mysql)
├── memory(-libsql/-mysql) rag rag-libsql rag-chroma
├── context compaction           # 上下文洋葱模型、上下文压缩
├── agent                        # AgentRuntime / createAgent / AgentLoop / delegate
├── boot                         # 配置 schema + 领域 provider + bootstrap
├── voice voice-openai voice-minimax voice-volcengine
└── assistant-ui-runtime

vico/server/         # 应用后端（Hono，端口 3001）
├── src/index.ts     # bootstrap → 启动定时任务调度器 → serve（含 websocket）
├── src/app.ts       # 中间件：CORS、路径差异化限流、session 注入、/health
├── src/container.ts # 容器单例 + 应用层服务注册
├── src/api/         # 19 个路由模块 + ws/（终端 WebSocket）
├── src/agent/       # getAgent 薄封装、Agent 个人主页 / 技能 / 记忆加载
├── src/services/    # agent、knowledge、model、thread 业务服务
├── src/chat/        # 对话执行（chat.ts）+ run 注册表（run-registry.ts）
├── src/apps/        # 轻应用：扫描、构建、注入子 app
├── src/cards/       # Agent Home 卡片：清单、注册表、编译、SDK
├── src/scheduled/   # 定时任务：cron、runner、30s 轮询调度器
├── src/voice/       # 语音厂商注册表（openai / minimax / volcengine）
├── src/db/          # Drizzle schema / 迁移 / 初始化
└── src/auth/        # better-auth 实例 + seed 默认管理员

vico/web/            # 管理台（Vite，端口 5173）
├── src/router.tsx   # /dashboard /chat /agents/:id /apps /tasks /knowledge/:id /settings /login
├── src/pages/       # 页面（chat、agent-chat、dashboard、settings 等按目录拆分）
├── src/components/  # 布局、assistant-ui 封装、file-explorer、shadcn ui
├── src/api/         # REST 客户端 + SSE
├── src/stores/      # zustand 状态
└── src/tools/       # 前端工具渲染（read/edit/write 等卡片）

vico/skills/         # 内置 Skill（SKILL.md + references/ + scripts/）
cards/               # Agent Home 卡片（card.json + web.tsx + server.ts）
apps/                # 轻应用（app.json + Vite 前端 + 可选 server/index.js）
docs/                # architecture.md、最佳实践、feature/、insights/
```

## 核心链路速览

```
POST /api/v1/chat (SSE)
  → 中间件：CORS → 限流 → session 注入 → Auth Guard
  → chat.ts：解析/创建 thread → getAgent(agentId)
  → AgentFactory（DB 配置 → AgentConfig：模型、审批模式、workspace、技能、工具）
  → AgentRuntime 缓存 / createAgent
  → AgentLoop：上下文处理器按 Priority 拼装提示词（system prompt + skills + 记忆 + RAG）
       → 模型调用（@vico/model）
       → 工具执行（策略 auto/always/never + 审批模式）→ 需审批时挂起并落库
       → 上下文自动压缩（compaction）与 checkpoint
  → 引擎 Chunk → stream-ag-ui → SSE（前端 assistant-ui 渲染）
  → thread / turn / message 落库 → 事件广播（@vico/events）
```

- **断线策略**：SSE 断开**不中断** run（`chat.on_disconnect: detach`）；只有 `POST /api/v1/runs/:runId/cancel` 才 abort（见 `src/chat/run-registry.ts`）。
- **会话模型**：`threads` / `turns` / `thread_messages`，外加 `agent_main_threads` 记录每个 Agent 的主对话。

## 编码规范

### 后端（强制）

详见 [docs/ts-server-best-practices.md](docs/ts-server-best-practices.md)。要点：

- 路由 handler 第一行 `getAuthContext(c)`；不写业务逻辑、不写 try-catch（异常冒泡到 `app.onError`）
- 业务规则进 `src/services/`；实例从 `getContainer()` 取
- 主键 `uuid()`，时间戳 `Date.now()`；Drizzle 类型安全 API
- 避免 `any`；ESM 导入带 `.js`

### 前端（强制）

详见 [docs/react-best-practices.md](docs/react-best-practices.md)。要点：

- 按可理解性拆组件（弹窗/表单 > 60 行必拆）
- 每个数据驱动组件覆盖 Skeleton / Empty / Error / Data 四态
- 导入顺序：React → 第三方 → API/Hooks → UI → 子组件 → 类型

### 注释与文档（强制）

- 导出函数/组件/类型写 JSDoc（用途、参数、返回值）；关键逻辑行写意图注释
- 完成关键功能后写 `docs/insights/{模块}-{功能}.md`；改核心模块前先读 `docs/architecture.md`

## 常用命令

```bash
pnpm dev                  # server:3001 + web:5173
pnpm build                # 全量构建（turbo）
pnpm dev:server           # 只起服务端
pnpm dev:web              # 只起前端
pnpm db:migrate           # drizzle 迁移
pnpm app:build <appId>    # 构建轻应用前端
pnpm docs:check           # 校验文档中的路径引用
```

- 服务端配置：`vico/server/server.config.yaml`（支持 `${ENV_VAR}` 插值）
- 框架默认配置：`packages/boot/src/config/default.config.yaml`
- 默认账号：`admin` / `admin123`

## 关键模式

| 模式 | 说明 |
|---|---|
| DI 容器 | `getContainer()` 取服务/配置；框架 token 见 `packages/boot/src/tokens.ts`，应用层 token 见 `vico/server/src/container.ts` |
| 配置四段式 | zod schema（`packages/boot/src/config/schemas/`）→ `default.config.yaml` → `server.config.yaml` 覆盖 → `getConfig('段名')` |
| Provider | 每个领域一个 provider，在 `register` 阶段绑定服务并声明本域配置段 |
| 工具策略 | `ToolPolicy`（auto/always/never）+ `ToolKind`（readonly/mutation）+ `ApprovalMode`（approve-all/readonly/workspace/full-access） |
| 上下文洋葱 | `ContextProcessor` 按 `Priority` 改写 `ModelRequestContext`（系统提示词、技能、记忆、文件工具选择） |
| 后端适配器 | `thread`/`checkpoint`/`memory`/`rag` 契约包 + `-libsql`/`-mysql`/`-chroma` 实现包，由 `storage` 配置段选择 |
| SSE | `ReadableStream` + `text/event-stream`，事件由 `aguiSSEResponse` 编码 |

## 文档索引

- [docs/architecture.md](docs/architecture.md) — 当前架构（分层、包职责、数据流、数据表、API、配置）
- [docs/ui-components.md](docs/ui-components.md) — shadcn/ui 组件清单
- [docs/assistant-ui-components.md](docs/assistant-ui-components.md) — 聊天 UI 封装
- [docs/light-apps.md](docs/light-apps.md) — 轻应用托管协议
- `docs/insights/` — 按模块沉淀的实现说明与决策记录

## UI 备注

- shadcn/ui：`radix-rhea` 风格、`neutral` 基色、启用 CSS 变量，别名 `@/components/ui`；类名合并用 `@/lib/utils` 的 `cn()`
- 聊天 UI 全部封装在 `vico/web/src/components/assistant-ui/`，基于 `@assistant-ui/react` 与 `@assistant-ui/react-markdown`
