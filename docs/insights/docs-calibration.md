# docs-calibration — 项目文档校准记录（2026-12-22）

## 背景

项目从「Mastra + `packages/server` 单体」迁移到「自研 `@vico/*` 框架 + `vico/server` + 38 个 workspace 包」期间，代码改了 1500+ 次提交，但四份「入口级」文档没跟着改：新人和 AI Agent 按文档操作会直接落空（路径不存在、模块不存在、API 不存在）。

本次以**代码为唯一事实来源**重写了四份入口文档，并顺带修正三份被它们引用的规范文档。

## 漂移的具体表现

| 文档 | 漂移内容 | 后果 |
|---|---|---|
| `AGENTS.md` | 要求「先加载 mastra skill」「在 `server/src/mastra.ts` 注册 agent/tool/workflow」 | Mastra 已移除，指令指向不存在的文件；Agent 会把时间花在找一个不存在的框架上 |
| `CLAUDE.md` | `packages/server`+`packages/web`+`packages/skills` 目录、pnpm 9、AI SDK 4、better-sqlite3、17 张表 | 所有路径失效；技术栈判断错误（例如按 AI SDK 4 写代码会编不过） |
| `docs/architecture.md` | 描述 `pipeline.ts` 14 步、`installed_skills`/`agent_skills`/`chunks`/`tool_call_logs` 表、手写 SSE `text_delta/done/error`、`getDb()` 单例 | 表结构、模块、协议全是旧的；按它排障会查错表、改错文件 |
| `PLAN.md` | 路径指向 `packages/agent/src/tool/builtin/**`；两项方案后来被反向否决仍记为待办 | 会被当成「漏做的需求」重复实现 |
| `ts-server-best-practices.md` | 目录树、`getDb()` 单例、手写 SSE、Skill `manifest.json + tools.ts` | 与新代码规范冲突，是最容易被照抄的一份 |
| `assistant-ui-components.md` | 「30 个平铺文件」逐篇讲解 | 实际 148 个 `.tsx` 且已重组进 `elements/`，全部路径失效 |
| `ui-components.md` / `server/README` | `packages/web`、56 个组件、`evals` 模块 | 轻量失效 |

## 校准方法（可复用）

1. **先跑事实采集，不凭记忆写**：包职责取各 `packages/*/src/index.ts` 首行注释；表清单取 `db/schema.ts` 的 `sqliteTable(...)`；端点取 `grep "app.(get|post|…)\('/api"`；配置取 `server.config.yaml` + `packages/boot/src/config/schemas/`。
2. **逐条断言而非概括**：写「19 个路由模块」就对照 `router.ts` 数一遍；写「17 张业务表」就数 `sqliteTable`；写「默认 30 次/分」就回 `app.ts` 的 `getRateLimit` 确认。
3. **交叉验证可疑结论**：例如 PLAN 1.1 声称「绝对路径必须收容」，实际 `packages/utils/src/workspace-path.ts` 的注释明确写了「不做收容」。这类冲突不能靠猜，要看实现与注释。
4. **写完做一次路径自检**：把文档里反引号包裹的 `*.ts/*.tsx/*.json/*.yaml` 抽出来逐个 `os.path.exists`，能抓出大部分笔误。

## 本次改动

- 重写：`AGENTS.md`、`CLAUDE.md`、`docs/architecture.md`、`docs/assistant-ui-components.md`
- 重写并按落地状态重排：`PLAN.md`（✅ / 🚧 / ⛔ + 「方案被推翻」说明）
- 局部重写：`docs/ts-server-best-practices.md`（目录、分层、DB 连接、服务模式、流式响应、启动流程、Skill 规范六节 + 校准横幅）
- 定点修：`docs/ui-components.md`、`vico/server/README.md`
- 清理：删除 `.agents/skills/mastra/`（框架已移除，技能无使用场景）并把 `skills-lock.json` 置空

**未改动**：`docs/insights/` 既有文档、`docs/feature/`、`docs/superpowers/`、`docs/kun/`、`docs/mastra/` —— 它们是历史决策记录，改写等于篡改历史。`AGENTS.md` 已明确「与代码冲突时以代码为准」。

## 根因

1. **入口文档没有所有者**：`CLAUDE.md`/`AGENTS.md` 是给 Agent 看的，但改架构时没人负责同步它。
2. **架构文档写成「快照」而非「索引」**：`architecture.md` 复制了大量表名、函数名、协议字段，这些最容易失效。改成「分层 + 职责 + 指路」比罗列实现更耐久。
3. **历史文档与现行文档混放**：`docs/` 下同时存在「现行规范」和「某次迁移的计划稿」，读者无法区分。现在 `AGENTS.md` 给了分流规则：现行看 `architecture.md` 与最佳实践，历史看 `insights/`。

## 防漂移措施

### 已落地：`pnpm docs:check`

`scripts/check-docs.mjs`：抽出 `AGENTS.md`、`CLAUDE.md`、`PLAN.md`、`docs/` 现行文档中用反引号包裹的路径引用，逐个做存在性校验，失效即非零退出，可直接挂 CI。

- 只校验含 `/` 的片段，纯文件名跳过；
- 支持相对 `vico/server/src`、`vico/web/src`、`vico/web/src/components`、`packages`、`apps`、`docs` 的简写；
- 含 `已作废/已下线/历史` 的行跳过（用于刻意保留的历史路径说明）；
- `references/`、`assets/`、`server/index.ts` 这类目录模板单独放行。

上线首跑就抓到两处真实失效：`react-best-practices.md` 的 `agent-detail/types.ts`（目录已改名 `agent-chat/cards/`）、`ts-server-best-practices.md` 的 `service/`（应为 `services/`），均已修。

### 待做

- 挂进 CI / pre-commit，而不是靠人记得跑。
- `architecture.md` 里尽量写「目录/职责/入口文件」，少写字段级细节；细节交给代码注释。
- 任何「包拆分 / 目录搬迁 / 协议替换」的 PR，模板里加一项「是否跑了 `pnpm docs:check`」。
