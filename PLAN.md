# Coding Agent 能力补齐计划（含落地状态）

> 校准时间：2026-12-22。原计划写于 `packages/agent/src/tool/builtin/**` 时代，工具包后来已拆分为 `@vico/tool` / `@vico/fs-tool` / `@vico/bash-tool` / `@vico/browser-tool`，本版已按现行结构更新路径，并标注每项的真实落地状态。
>
> 状态标记：✅ 已落地（可能与原方案不同）｜🚧 部分落地｜⛔ 未做 / 决定不做

## 状态总览

| 项 | 内容 | 状态 | 现在在哪 |
|---|---|---|---|
| 1.1 | 统一路径解析 | ✅（方案变更） | `packages/utils/src/workspace-path.ts` |
| 1.2 | workspace 打通 / 工具过滤 | ✅（方案变更） | `packages/boot/src/providers/fs-provider.ts`、`packages/fs-tool/src/fs-tool-selection-processor.ts` |
| 2.1 | Git 工具套件 | ⛔ | 用 `bash` 直接跑 git，未做专用工具 |
| 2.2 | HTTP 请求工具 | ✅ | `packages/tool/src/builtin/web-fetch-tool.ts` |
| 2.3 | edit 行号模式 | ⛔（决定不改） | 保持精确字符串替换：`packages/fs-tool/src/edit-tool.ts` |
| 3.1 | bash 工具改进 | 🚧 | `packages/bash-tool/`（已拆分，exitCode/ssh 已做，dryRun/session 流式未做） |
| 3.2 | 包管理工具 | ⛔ | 未做 |
| 3.3 | 任务规划工具 | ✅ | `packages/tool/src/builtin/todo-tool.ts` |
| 4.1 | LSP 集成 | ⛔ | 未做 |
| 4.2 | Skill 脚本执行 | ⛔（方案变更） | 技能改为 `SKILL.md` + `skill_read` 渐进披露，脚本用 `bash` 跑 |
| 4.3 | 子 Agent 委托 | ✅ | `packages/agent/src/tools/delegate-tool.ts` |
| 4.4 | 浏览器工具 | ✅ | `packages/browser-tool/` |

---

## Phase 1: 基础修复

### 1.1 统一路径解析 ✅（方案变更）

**原问题**：6 个文件工具各自复制 `resolvePath()`。

**实际落地**：统一函数在 `@vico/utils`，供所有 fs 工具调用。

- `resolveToolPath(workspace, path)` — 相对路径基于 workspace 解析；绝对路径（含 `~`）直接放行；相对路径但缺 workspace 时报明确错误。
- `displayPath(workspace, absPath)` — workspace 内显示相对路径，其余原样返回。
- `resolveWorkspacePath()` 保留但已 `@deprecated`。

**与原方案的差异**：原方案要求「绝对路径也必须落在 workspace 内，否则抛错」（containment）。实际设计反转为**不做收容**——Agent 需要访问 workspace 之外的系统路径（如读取项目外的配置、执行系统工具）。安全边界改由**审批模式**承担（见 1.2 / 工具审批），而非路径收容。

### 1.2 workspace 与工具启用 ✅（方案变更）

**原问题**：`chat.ts` 从不设置 workspace，文件工具永不可用；DB 的 `builtin_tools` 字段从未被消费。

**实际落地**：

- workspace 来自配置段 `fs.base_path`，由 `@vico/boot` 的 `fsProvider` 展开 `~` 后绑定为 token `workspace` / `filesystem`。
- 线程级工作区可绑定，`/api/v1/threads/:threadId/fs/*` 与终端都以它为准。
- 工具不再用 DB 白名单过滤，改为 **tag + 上下文处理器**：工具标 `requires-workspace`，由 `fsToolSelectionProcessor`（`agent.context-processor` 标签）按会话情况决定文件工具组是否进入本轮工具集。
- `agents` 表已无 `builtin_tools` 字段（现有关联字段：`model_id`、`rag_mode`、`max_steps`、`kb_id`、`voice_*`、`card_config`）。

---

## Phase 2: 核心 Coding 工具

### 2.1 Git 工具套件 ⛔

未实现专用 `git_*` 工具。当前由 `bash` 工具直接执行 `git status/diff/log/commit`，模型自行解析输出；Windows 下 `packages/bash-tool/src/resolve-git-bash.ts` 只负责定位 Git Bash 以便执行 shell，不是 Git 工具。

**保留理由**：git 输出形态稳定、命令组合多，专用工具收益有限且维护成本高。若要做，应作为独立包 `@vico/git-tool`，而不是塞进 builtin。

### 2.2 HTTP 请求工具 ✅

`packages/tool/src/builtin/web-fetch-tool.ts`：method / headers / body / timeout，仅 HTTP(S)，大响应截断。

### 2.3 edit 行号编辑模式 ⛔（决定不改）

`packages/fs-tool/src/edit-tool.ts` 只保留精确字符串替换（`oldString` → `newString`，含换行归一化与未命中提示），输出带行号上下文。行号模式与字符串模式并存会让模型选错模式、且容易在并发编辑下错位，故放弃。

---

## Phase 3: 高级工具

### 3.1 bash 工具改进 🚧

已拆分到 `packages/bash`（解析/策略/执行抽象）+ `packages/bash-tool`（工具壳）+ `packages/bash-ssh`（远端）。

- ✅ 输出明确含 `exitCode`（`number | null`）
- ✅ `bash.backend` 支持 `local` / `ssh` 两种执行后端
- ✅ 以会话 workspace 为 cwd
- ⛔ `dryRun` 参数未做
- ⛔ 流式增量输出 / session 轮询未做（改为终端 WebSocket 承担长连接交互场景）

### 3.2 包管理工具 ⛔

未做 `package_install` / `package_run`。理由：等价于「跑一条 shell 命令」，用 `bash` + 审批即可，单独封装只是多一层维护。

### 3.3 任务规划工具 ✅

`packages/tool/src/builtin/todo-tool.ts`：`todo_write` 维护结构化任务列表，用于多步任务跟踪。

---

## Phase 4: 高级能力

### 4.1 LSP 集成 ⛔

未实现。当前代码理解能力由 `fs-tool`（read/glob/grep）+ `bash`（tsc/eslint/vitest 等）承担。

### 4.2 Skill 脚本执行 ⛔（方案变更）

技能体系整体换掉了：不再是 `manifest.json + tools.ts` 的可执行插件，而是 **`SKILL.md` 文档 + 渐进披露**（见 `packages/skill`）：

- 提示词里只注入技能名与描述，模型按需调用 `skill_read` 读正文、`skill_list` 列举；
- 技能目录可带 `scripts/`，需要执行时走 `bash` 工具，天然复用审批策略，不再单开 `skill_execute`。

### 4.3 子 Agent / 委托 ✅

`packages/agent/src/tools/delegate-tool.ts`（含 `delegate-prompts.ts`）：子 Agent 继承父级模型与 workspace 等配置，使用受限工具集，结果回传父 Agent。

### 4.4 浏览器工具 ✅

`packages/browser-tool/`：`browser_navigate` / `browser_snapshot` / `browser_click`，基于 Playwright，浏览器实例按会话管理。

---

## 后续待办（按当前架构重排）

1. **LSP 轻量版**：只做 `diagnostics`（打开文件→取诊断），不做补全/跳转。落在新包 `@vico/lsp-tool`，由 boot 按配置装配。
2. **Git 只读工具**（可选）：`git_status` / `git_diff` / `git_log` 三个只读工具，减少模型解析自由文本的错误率；写操作仍走 `bash` + 审批。
3. **bash 流式输出**：若需要长命令实时回显，复用 `@vico/terminal` 的会话回放机制，而不是在工具里加轮询。
