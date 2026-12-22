# TypeScript 后端最佳实践

> **校准 2026-12-22**：服务端已从「`packages/server` + 模块级单例 + 手写 SSE」迁移为「`vico/server` + DI 容器（`@vico/di`/`@vico/boot`）+ ag-ui 流协议」。本文已更新目录结构、数据库连接、服务模式、流式响应四节；路由/类型/错误/ESM 等章节仍然适用。架构全貌见 [architecture.md](architecture.md)。

## 一、项目结构

### 目录规范

```
vico/server/src/
├── index.ts              # 启动：bootstrap → startScheduler → serve（含 websocket）
├── app.ts                # Hono app：onError、CORS、路径差异化限流、session 中间件、ws 注册
├── bootstrap.ts          # 应用层启动：迁移 / seed / 建表 / 清理定时器
├── container.ts          # 容器单例（框架 token + 应用层服务）
├── tokens.ts             # 应用层 token 类型
├── config/               # 应用层配置 schema（server/auth/database/apps/cards/chat/upload）
├── api/                  # 路由层：仅鉴权、参数校验、调用 service
│   ├── router.ts         # REST 路由注册入口
│   ├── helpers.ts        # getAuthContext 等共享辅助
│   ├── chat.ts / threads.ts / agents.ts / …
│   └── ws/               # WebSocket 路由（终端）
├── services/             # 业务服务（agent / knowledge / model / thread）
├── chat/                 # 对话执行 chat.ts + run 注册表 run-registry.ts
├── agent/                # getAgent 薄封装、Agent 主页/技能/记忆加载、应用层工具
├── apps/                 # 轻应用：扫描 / 构建 / 子 app 注入
├── cards/                # Agent Home 卡片：清单 / 注册表 / 编译 / SDK
├── scheduled/            # 定时任务：cron / runner / scheduler / service
├── voice/                # 语音厂商注册表与模型解析
├── lib/                  # agent-factory、rag-manager、workspace、crypto 等
├── providers/            # 应用层 provider（services-provider.ts）
├── db/                   # schema / auth-schema / migrate / init-libsql
└── auth/                 # better-auth 实例 + seed
```

### 分层原则

| 层 | 职责 | 禁止 |
|----|------|------|
| `api/`（路由） | 鉴权、参数校验、调用 service、返回响应 | 业务逻辑、直接查库、try-catch |
| `services/`（服务） | 业务逻辑、编排、数据库操作 | 操作 Hono Context |
| `db/`（数据） | 连接、Schema、迁移 | 业务逻辑 |

**关键规则：数据库查询封装在 `services/`；路由层与框架层不得直接按路径 import 连接，一律经容器解析（`getContainer().get('db')`）。**

```
请求 → 中间件链（CORS / 限流 / Session / Auth Guard）
     → 路由（api/）
       → getAuthContext(c) → { userId, role }
         → services/ → 业务逻辑 + 数据库查询
           → db/ → Drizzle ORM → libsql / mysql
     → Response（JSON，或 ag-ui SSE 流）
```

---

## 二、路由层规范

### 2.1 路由文件签名

每个路由文件导出注册函数，通过 `router.ts` 统一注册：

```typescript
// ✅ 标准路由文件签名
import { Hono } from 'hono';
import type { Variables } from '../index.js';

export function agentRoutes(app: Hono<{ Variables: Variables }>) {
  // 在此注册路由
}
```

```typescript
// router.ts —— 统一注册
import { Hono } from 'hono';
import type { Variables } from '../index.js';
import { agentRoutes } from './agents.js';
// ...

export function registerRoutes(app: Hono<{ Variables: Variables }>) {
  agentRoutes(app);
  skillRoutes(app);
  // ...
}
```

### 2.2 Auth Context 提取

**每个 `/api/v1/*` 路由的第一行必须是 `getAuthContext(c)`：**

```typescript
import { getAuthContext } from './helpers.js';

app.get('/api/v1/agents', (c) => {
  const auth = getAuthContext(c);
  if (auth instanceof Response) return auth;  // 未认证，直接返回 401

  // auth.userId 可直接传递给 service
  const rows = agentService.list();
  return c.json(rows);
});
```

**`getAuthContext` 永远在第一行调用，不允许延迟到需要时才调用。** 路由层不自行解析 session。

### 2.3 响应规范

```typescript
// ✅ 成功返回
return c.json(data);                          // 200
return c.json({ id, message: 'created' });    // 200 (创建成功)
return c.json({ message: 'updated' });        // 200 (更新成功)
return c.json({ message: 'deleted' });        // 200 (删除成功)

// ✅ 错误返回
return c.json({ error: 'Agent not found' }, 404);
return c.json({ error: 'Unauthorized' }, 401);
return c.json({ error: 'agentId and message are required' }, 400);
```

### 2.4 路由处理函数模式

路由层只做参数提取和鉴权，所有数据库操作委托给 service 层：

```typescript
// ✅ GET 列表：调用 service，直接返回
app.get('/api/v1/agents', (c) => {
  const auth = getAuthContext(c);
  if (auth instanceof Response) return auth;
  const rows = agentService.list();
  return c.json(rows);
});

// ✅ GET 详情：调用 service + 404 守卫
app.get('/api/v1/agents/:id', (c) => {
  const auth = getAuthContext(c);
  if (auth instanceof Response) return auth;
  const id = c.req.param('id');

  const agent = agentService.getById(id);
  if (!agent) return c.json({ error: 'Agent not found' }, 404);
  return c.json(agent);
});

// ✅ POST 创建：校验 → 调用 service → 返回
app.post('/api/v1/agents', async (c) => {
  const auth = getAuthContext(c);
  if (auth instanceof Response) return auth;
  const body = await c.req.json();
  const { name } = body;

  if (!name?.trim()) {
    return c.json({ error: 'name is required' }, 400);
  }

  const id = agentService.create({ name });
  return c.json({ id, message: 'created' });
});

// ✅ PATCH 更新：调用 service + 404 守卫
app.patch('/api/v1/agents/:id', async (c) => {
  const auth = getAuthContext(c);
  if (auth instanceof Response) return auth;
  const id = c.req.param('id');
  const body = await c.req.json();

  const result = agentService.update(id, body);
  if (!result) return c.json({ error: 'Agent not found' }, 404);
  return c.json({ message: 'updated' });
});

// ✅ DELETE 删除：调用 service → 返回
app.delete('/api/v1/agents/:id', (c) => {
  const auth = getAuthContext(c);
  if (auth instanceof Response) return auth;
  const id = c.req.param('id');

  agentService.delete(id);
  return c.json({ message: 'deleted' });
});
```

### 2.5 路由层禁止事项

- **不要在路由中写复杂业务逻辑** —— 提取到 `services/` 层
- **不要直接在路由中查询数据库** —— 所有 DB 操作必须通过 service，路由只能调用 service
- **不要裸写复杂 SQL** —— 用 Drizzle ORM 查询 API
- **不要重复 `getAuthContext` 之后的鉴权逻辑** —— auth guard 中间件已校验 session
- **不要吞掉错误** —— 让异常自然冒泡，Hono 会返回 500

---

## 三、数据库规范

### 3.1 连接获取

```typescript
import { getContainer } from '../container.js';

// ✅ 连接由 bootstrap() 注入容器，按需解析
const db = getContainer().get('db');
```

- 应用层连接 token `db`（Drizzle 实例，libsql 或 mysql）由 `bootstrap.ts` 显式注入。
- 框架层的线程/记忆/检查点从容器取 `thread` / `memory` / `checkpointStore` 等 token，各实现包（`-libsql` / `-mysql`）由 `storage` 配置段选择。
- 需要裸连接（BLOB / 向量）时取 libsql `client` token。

### 3.2 查询模式

```typescript
// ✅ 条件查询
const agent = db.select().from(agents)
  .where(eq(agents.id, id))
  .get();

// ✅ 列表查询 + 排序
const rows = db.select().from(agents)
  .orderBy(desc(agents.updated_at))
  .all();

// ✅ 插入
const id = uuid();
const now = Date.now();
db.insert(agents).values({
  id, name,
  created_at: now, updated_at: now,
}).run();

// ✅ 更新
db.update(agents).set({ name: 'new name', updated_at: Date.now() })
  .where(eq(agents.id, id))
  .run();

// ✅ 删除
db.delete(agents)
  .where(eq(agents.id, id))
  .run();

// ✅ Upsert（冲突时更新）
db.insert(agent_skills).values({
  agent_id: id, skill_name: name, config: '{}',
}).onConflictDoUpdate({
  target: [agent_skills.agent_id, agent_skills.skill_name],
  set: { config: '{}' },
}).run();

// ✅ SQL 表达式（自增计数）
db.update(conversations).set({
  message_count: sql`message_count + 2`,
  updated_at: now,
}).where(eq(conversations.id, conversationId)).run();
```

### 3.3 数据规范

| 规范 | 说明 |
|------|------|
| 主键 | 统一用 `uuid()` 生成，不用自增 |
| 时间戳 | `Date.now()` 存储 Unix 毫秒数 |
| JSON 字段 | 插入时 `JSON.stringify()`，读取后 `JSON.parse()` |
| Boolean 字段 | SQLite 无 bool，用 `0`/`1`（Drizzle integer 类型） |
| snaked_case 列名 | Schema 列名用 `snake_case`，与数据库一致 |
| 级联删除 | 手动执行关联表删除（SQLite FK 不保证级联行为一致） |

---

## 四、单例与服务模式

### 4.1 服务类构造注入

```ts
export class KnowledgeManager {
  constructor(
    private readonly db: AppDb,
    private readonly rag: RAGManager,
    private readonly storage: StorageManager,
  ) {}
}
```

服务类**不持有容器、不 import 全局单例**；在 `providers/services-provider.ts` 的 `register` 阶段按依赖拓扑懒绑定，由容器保证单实例。

> ⚠️ 已废弃写法：模块级 `skillManager` / `toolExecutor` / `shortTermMemory` / `longTermMemory` / `ragManager` / `getDb()`。旧代码里还能看到，新代码不要照抄。

### 4.2 什么时候需要「唯一实例」

- 进程内注册表、调度器、Agent 运行时缓存这类「一个进程只能有一份」的对象 → 交给容器 scope
- 其余一律走容器解析；测试时用容器替换实现，而不是打桩模块单例

## 五、配置管理

### 5.1 配置文件

```typescript
// config.ts —— 模块级导出，全局可用
export const config = loadConfig();

// 使用
import { config } from '../config.js';
console.log(config.server.port);
```

### 5.2 配置接口定义

```typescript
// ✅ 用 interface 定义完整配置类型
interface AppConfig {
  server: {
    port: number;
    deploy_mode: 'private' | 'saas';
  };
  memory: {
    stm_window: number;
    ltm_auto_extract: boolean;
    ltm_max_entries: number;
  };
  // ...
}
```

### 5.3 环境变量插值

YAML 中 `${ENV_VAR}` 语法自动替换：

```yaml
# server.config.yaml
llm:
  models:
    - provider: openai
      model_name: gpt-4o
      api_key: ${OPENAI_API_KEY}
```

```typescript
function resolveEnv(value: string): string {
  if (value.startsWith('${') && value.endsWith('}')) {
    const envKey = value.slice(2, -1);
    return process.env[envKey] || value;
  }
  return value;
}
```

---

## 六、中间件规范

### 6.1 中间件链顺序

```typescript
// index.ts —— 中间件注册顺序即为执行顺序
app.use('*', cors(...));             // 1. CORS
app.use('*', rateLimitMiddleware);   // 2. 限流
app.get('/health', healthCheck);     // 3. 健康检查（跳过后续）
app.use('*', sessionMiddleware);     // 4. Session 注入
app.use('/api/v1/*', authGuard);     // 5. Auth 守卫
app.on(['POST','GET'], '/api/auth/*', auth.handler); // 6. better-auth
registerRoutes(app);                 // 7. 业务路由
```

### 6.2 中间件编写

```typescript
// ✅ 标准 Hono 中间件模式
app.use('*', async (c, next) => {
  // 前置处理
  const session = c.get('session');
  if (skipCondition) return next();  // 跳过本中间件

  // 核心逻辑
  const result = await doSomething(c);

  // 注入上下文
  c.set('key', result);

  // 继续到下一个中间件/路由
  await next();
});
```

### 6.3 Auth Guard 模式

```typescript
// ✅ 路由守卫 —— 校验失败直接返回 401，不调用 next()
app.use('/api/v1/*', async (c, next) => {
  const session = c.get('session');
  const user = c.get('user');
  if (!session || !user) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  return next();
});
```

---

## 七、对话流（SSE / ag-ui）

### 7.1 不要手写 SSE 编码

```ts
import { aguiSSEResponse } from '@vico/stream-ag-ui';

// 引擎 Chunk 流（@vico/stream）→ ag-ui 事件 → SSE Response
return aguiSSEResponse(chunkStream);
```

- 引擎事件协议在 `@vico/stream`：`text_delta` / `reasoning_delta` / `tool_call` / `tool_result` / `tool_approval_request` / `file` / `source` …
- 线协议由 `@vico/stream-ag-ui` 转换，前端用 `@assistant-ui/react-ag-ui` 消费
- **断线不打断执行**：run 的中断信号由 `chat/run-registry.ts` 持有，只有 `POST /api/v1/runs/:runId/cancel` 才 abort

### 7.2 新增事件类型

先在 `@vico/stream` 加 Chunk 类型与 payload，再在 `stream-ag-ui/src/chunk-to-agui.ts` 补映射。不要在路由里拼 `data: {...}` 字符串。

## 八、类型安全

### 8.1 类型定义位置

```typescript
// ✅ 模块专属类型 —— 定义在模块的 types.ts 中
// skill/types.ts
export interface SkillManifest { /* ... */ }
export interface SkillTool { /* ... */ }

// ✅ 跨模块共享的接口 —— 定义在使用方或公共处
// agent/pipeline.ts
export interface PipelineContext {
  agentId: string;
  userId: string;
  conversationId?: string;
}
```

### 8.2 避免 any

```typescript
// ❌ 避免
function handle(data: any) { /* ... */ }
catch (err: any) { console.log(err.message); }

// ✅ 优先
function handle(data: Record<string, unknown>) { /* ... */ }
catch (err: unknown) {
  const msg = err instanceof Error ? err.message : 'Unknown error';
}
```

### 8.3 JSON 字段处理

```typescript
// 存储：显式序列化
config: JSON.stringify(configOverride)

// 读取：显式解析
const config = JSON.parse(row.config);

// 声明类型时标注 JSON 字段为 string
// config: string  (not object — it's stored as JSON text)
```

---

## 九、错误处理

### 9.1 路由层

```typescript
// ✅ 路由层不写 try-catch，Hono 自动处理 500
// 仅在需要特定错误信息时 catch 并返回
app.post('/api/v1/chat', async (c) => {
  const body = await c.req.json();
  // 参数校验 —— 提前返回
  if (!body.agentId || !body.message) {
    return c.json({ error: 'agentId and message are required' }, 400);
  }
  // 业务逻辑 —— 异常自然冒泡到 Hono
  const result = await runPipeline(body.message, ctx);
  return new Response(result.stream, { headers: {...} });
});
```

### 9.2 核心模块

```typescript
// ✅ 核心模块可以 try-catch 做降级处理
async execute(toolName: string, args: unknown, context: ToolContext) {
  try {
    const parsedArgs = typeof args === 'string' ? JSON.parse(args) : args;
    return await tool.handler(parsedArgs, context);
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : 'Unknown' };
  }
}
```

### 9.3 非关键路径

```typescript
// ✅ 非关键异步操作 —— 静默失败不影响主流程
longTermMemory.extractAndStore(ctx.userId, messages)
  .catch(() => {});  // LTM 提取失败不阻塞对话
```

---

## 十、ESM 导入规范

### 10.1 文件扩展名

```typescript
// ✅ 始终带 .js 扩展名（ESM 规范）
import { getContainer } from '../container.js';
import type { Variables } from '../index.js';
```

### 10.2 导入顺序

```typescript
// 1. Node 内置模块
import { readFileSync, existsSync } from 'node:fs';

// 2. 第三方库
import { Hono } from 'hono';
import { eq, and } from 'drizzle-orm';

// 3. 本地模块（类型导入最后）
import { config } from '../config.js';
import { getAuthContext } from './helpers.js';
import type { Variables } from '../index.js';
```

---

## 十一、命名规范

| 类型 | 命名 | 示例 |
|------|------|------|
| 路由文件 | `kebab-case.ts` | `agent-skills.ts`、`knowledge-bases.ts` |
| 路由注册函数 | `xxxRoutes` | `agentRoutes`、`skillRoutes` |
| Manager 类 | `PascalCase` | `SkillManager`、`ToolExecutor` |
| 容器 token / 服务实例 | `camelCase` | `agentFactory`、`threadStore` |
| 接口/类型 | `PascalCase` | `AuthContext`、`AgentConfig` |
| 数据库表变量 | `snake_case` | `thread_messages`、`knowledge_bases` |
| 函数 | `camelCase` | `getAuthContext`、`runPipeline` |

---

## 十二、启动流程规范

启动被拆成「框架 bootstrap」与「应用初始化」两段，不要再手写 main() 串步骤。

```ts
// vico/server/src/index.ts
async function main() {
  await bootstrap();                 // 应用层：迁移 → seed → 建表 → 清理定时器（内部也装配框架容器）
  const container = getContainer();
  const logger = container.get('logger');
  startScheduler(logger);            // 定时任务调度器（30s 轮询）
  serve({ fetch: app.fetch, port: getConfig('server').port, websocket: { server: wss } });
}
```

- `app`（中间件 + 路由）与 `wss` 在 `app.ts` **模块加载时**创建，`index.ts` 只负责 serve。
- 新增初始化步骤：框架级放 `packages/boot/src/bootstrap.ts` 或对应 provider，应用级放 `vico/server/src/bootstrap.ts`；不要在 `main()` 里追加。
- 进程级兜底：`unhandledRejection` 只记录日志不退出（多会话并行时不能因单个游离 promise 带走整个服务）。

---

## 十三、开发 Skill 规范

Skill 已从「可执行插件（manifest.json + tools.ts）」改为 **`SKILL.md` 文档 + 渐进式披露**：提示词里只放名称与描述，模型需要时用 `skill_read` 读正文、`skill_list` 列举。执行动作交给工具（`bash`、`read` 等），不再在 Skill 里写 handler。

### 13.1 目录结构

```
vico/skills/my-skill/
├── SKILL.md        # 必需：YAML frontmatter + 正文（正文即模型读到的指令）
├── references/     # 可选：参考文档，按需用 skill_read 读取
├── scripts/        # 可选：脚本，由 bash 工具执行（走统一审批）
└── assets/         # 可选：静态资源
```

扫描目录由 `skills.scan_paths` 决定（默认 `../skills`、`~/vico/skills`）；每个 Agent 还有个人技能目录 `~/vico/agents/{agent-id}/skills/`。

### 13.2 SKILL.md frontmatter

```markdown
---
name: quotation-generator          # 必需，1–64 位小写字母/数字/连字符，全库唯一
description: 根据工程需求生成报价方案（一句话说清「什么时候该用它」）
license: MIT                       # 可选
compatibility: 需要 bash 工具       # 可选：依赖声明
user-invocable: false              # 可选：false = 不暴露给用户直接调用
metadata:                          # 可选：扩展键值
  owner: vico
---

（正文：角色、步骤、规则、输出格式。写「做什么/怎么做」，不要写代码）
```

解析实现见 `packages/skill/src/fs-skill-loader.ts`，`name` 不合规会直接加载失败。

### 13.3 写作要点

- `description` 决定模型是否挑中这个技能，写触发场景（「当用户要计算工程报价时」），别写营销词。
- 正文按「输入 → 步骤 → 输出格式」组织；需要查资料就写「用 `read` 读 references/xxx.md」。
- 需要执行命令时明确写出命令模板，由 `bash` 工具执行（受审批策略约束）。
- 技能是**知识**，不是权限边界：不要在 Skill 里假定自己能用某个未装配的工具。

---

## 十四、常见错误与避免

| 错误 | 正确做法 |
|------|---------|
| 路由中写 100 行业务逻辑 | 提取到 `agent/`、`skill/` 模块 |
| 使用 `any` 类型 | `Record<string, unknown>` 或 `unknown` + 类型守卫 |
| ESM 导入不带 `.js` | 始终写 `.js` 扩展名 |
| 在路由中直接操作 session | 通过 `getAuthContext(c)` 获取 |
| try-catch 吞掉所有错误 | 仅非关键路径可静默；关键路径让异常冒泡 |
| 用自增 ID | 统一用 `uuid()` |
| Schema 列名用 camelCase | 用 `snake_case` 与数据库一致 |
| 忘记手动级联删除关联表 | SQLite 的 FK 行为在不同版本不一致，统一手动处理 |
| 巨型方法/类不拆分 | 按职责提取子函数、子模块或委托类 |

---

## 十五、巨型方法与巨型类的拆分

### 15.1 何时拆分

| 信号 | 方法 | 类 |
|------|------|-----|
| 行数阈值 | 超过 60 行 | 超过 400 行 |
| 职责数量 | 做 3 件以上不相关的事 | 管理 4 个以上独立概念 |
| 注释分区 | 靠 `// ----` 分隔块来组织逻辑 | 靠 `// ----` 分隔不同职责域 |
| 测试困难 | 需要 mock 大量依赖才能测 | 需要 mock 的对象超过 5 个 |
| 复读成本 | 需要上下翻页才能理解全貌 | 打开文件需要 30 秒才能定位到目标代码 |

**核心原则：一个函数只做一件事；一个类只管理一个概念。**

### 15.2 拆分方法

> 以下示例写于「手写 pipeline + 模块级单例」时期，**仅用于演示拆分手法**。真实对话链路的提示词组装已由 `@vico/agent` 的上下文处理器（`@vico/context`）承担，对话执行见 `vico/server/src/chat/chat.ts`。


**手法：提取子函数（Extract Function）**

从长方法中识别出独立的逻辑块，提取为模块级 `function`（不挂在类上，避免污染 this）。

```typescript
// ❌ 巨型方法 —— 60+ 行，混合多个步骤
async chatHandler(agentId: string, message: string) {
  // 加载 agent 配置
  const agent = db.select().from(agents)
    .where(eq(agents.id, agentId))
    .get();
  if (!agent) throw new Error('Agent not found');
  if (!agent.enabled) throw new Error('Agent disabled');

  // 解析模型
  const modelEntry = modelRegistry.get(agent.model_id);
  if (!modelEntry) throw new Error('Model not configured');
  const model = modelEntry.create();

  // 构建系统提示词
  let systemPrompt = agent.system_prompt || '';
  const skillPrompts = await skillManager.getPromptsForAgent(agentId);
  systemPrompt += '\n' + skillPrompts.join('\n');
  const memories = await longTermMemory.retrieve(this.userId, message);
  if (memories.length > 0) {
    systemPrompt += '\n## 相关记忆\n' + memories.map(m => `- ${m.content}`).join('\n');
  }

  // 执行对话
  const { textStream, usage } = await streamText({
    model, system: systemPrompt, messages: [{ role: 'user', content: message }],
  });
  // ... 更多步骤
}
```

```typescript
// ✅ 拆分后 —— 每个函数单一职责，主方法变成编排层
async chatHandler(agentId: string, message: string) {
  const agent = loadAgent(agentId);                          // 加载 + 校验
  const model = resolveModel(agent.model_id);                // 模型解析
  const systemPrompt = await buildSystemPrompt(agent, message); // 提示词组装
  return executeChat(model, systemPrompt, message);          // 执行对话
}

// 提取为模块级纯函数（不挂在类上）
function loadAgent(agentId: string) {
  const agent = db.select().from(agents)
    .where(eq(agents.id, agentId))
    .get();
  if (!agent) throw new Error('Agent not found');
  if (!agent.enabled) throw new Error('Agent disabled');
  return agent;
}

function resolveModel(modelId: string) {
  const entry = modelRegistry.get(modelId);
  if (!entry) throw new Error(`Model not configured: ${modelId}`);
  return entry.create();
}

async function buildSystemPrompt(
  agent: { system_prompt?: string },
  message: string,
) {
  const parts: string[] = [];
  if (agent.system_prompt) parts.push(agent.system_prompt);
  const skillPrompts = await skillManager.getPromptsForAgent(agent.id);
  if (skillPrompts.length > 0) parts.push(skillPrompts.join('\n'));
  const memories = await longTermMemory.retrieve(this.userId, message);
  if (memories.length > 0) {
    parts.push('## 相关记忆\n' + memories.map(m => `- ${m.content}`).join('\n'));
  }
  return parts.join('\n');
}
```

**规则：**
- 提取的函数放在同一个文件内，不在类/对象上挂不必要的方法
- 优先提取纯函数（参数传入，返回值传出），最易测试
- 保留一个有名字的主方法作为"目录"，让读者一眼看懂流程步骤

### 15.3 拆分类

**手法一：提取子管理器（首选）**

当一个类管理多个独立概念时，将每个概念提取为独立的 Manager。

```typescript
// ❌ 巨型类 —— 400+ 行，管了 Skill、知识库、记忆三件事
class AgentManager {
  // Skill 相关方法
  async bindSkill(agentId: string, skillName: string) { /* ... */ }
  async unbindSkill(agentId: string, skillName: string) { /* ... */ }
  async getAgentSkills(agentId: string) { /* ... */ }

  // 知识库相关方法
  async bindKnowledgeBase(agentId: string, kbId: string) { /* ... */ }
  async unbindKnowledgeBase(agentId: string, kbId: string) { /* ... */ }

  // 记忆相关方法
  async storeMemory(agentId: string, content: string) { /* ... */ }
  async retrieveMemories(agentId: string, query: string) { /* ... */ }

  // Agent CRUD
  async create(data: CreateAgentInput) { /* ... */ }
  async update(id: string, data: UpdateInput) { /* ... */ }
  async delete(id: string) { /* ... */ }
}
```

```typescript
// ✅ 拆分为三个独立 Manager，各管自己的概念
class AgentSkillManager {
  bind(agentId: string, skillName: string) { /* ... */ }
  unbind(agentId: string, skillName: string) { /* ... */ }
  list(agentId: string) { /* ... */ }
}

class AgentKnowledgeManager {
  bind(agentId: string, kbId: string) { /* ... */ }
  unbind(agentId: string, kbId: string) { /* ... */ }
}

class AgentMemoryManager {
  store(agentId: string, content: string) { /* ... */ }
  retrieve(agentId: string, query: string) { /* ... */ }
}

// 主 Manager 仅保留 CRUD + 委托
class AgentManager {
  skills = new AgentSkillManager();
  knowledge = new AgentKnowledgeManager();
  memory = new AgentMemoryManager();

  create(data: CreateAgentInput) { /* ... */ }
  update(id: string, data: UpdateInput) { /* ... */ }
  delete(id: string) { /* ... */ }
}
```

**手法二：提取策略对象**

当单个方法内部有 switch/if-else 分支且每个分支逻辑很重时，用策略模式替换。

```typescript
// ❌ 分支臃肿的方法
async executeTool(name: string, args: unknown) {
  if (name === 'web_search') {
    // 30 行搜索逻辑
  } else if (name === 'file_read') {
    // 25 行文件读取逻辑
  } else if (name === 'database_query') {
    // 35 行数据库查询逻辑
  }
}

// ✅ 策略注册 + 分发
const toolStrategies: Record<string, ToolHandler> = {
  web_search: handleWebSearch,
  file_read: handleFileRead,
  database_query: handleDatabaseQuery,
};

async executeTool(name: string, args: unknown) {
  const handler = toolStrategies[name];
  if (!handler) return { success: false, error: `Unknown tool: ${name}` };
  return handler(args);
}
```

### 15.4 拆分检查清单

| 检查项 | 说明 |
|--------|------|
| 方法 ≤ 60 行 | 超过则必须提取子函数 |
| 类 ≤ 400 行 | 超过则考虑提取子 Manager 或策略对象 |
| 无 3 层以上嵌套 | if/for/try 嵌套过深 → 提取子函数或用 early return 扁平化 |
| 无幽灵注释分区 | 如果靠 `// ==== xxx ====` 分割方法内部，那就是提取信号 |
| 提取的函数是纯函数 | 能不依赖 this 就不依赖，参数进、返回值出 |
| 主方法可当目录读 | 顶层方法只包含一系列函数调用，像目录一样可快速扫读 |
