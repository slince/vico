# Agent 归属与共享（个人私有 + 可选共享）

## 背景

早期 `agents` 表是全局资源模型：`AgentManager.list()` 全量返回，创建/改/删只校验登录，不记录创建者、不校验归属。本次按产品口径给 Agent 引入**归属**：每个用户创建的 Agent 归自己（私有），可勾选共享给其他成员，可随时取消；管理员管所有，普通成员只管自己的。

## 口径与边界（对齐结论）

- **归属粒度**：全局共享 / 个人两类。私有 Agent 仅归属人 + admin 可见；共享 Agent 全员可见；`owner_id` 为 NULL 的系统全局 Agent 恒全员可见。
- **管理权**：后端兜底 admin 可写所有（`canWrite`）；但私有 Agent 对 admin 也不可见（列表/详情拦截，不在管理界面暴露）。普通成员只能管理自己的；系统全局 Agent 仅 admin 可写。
- **存量归属**：上线前已存在、非默认 Agent 的存量数据 `owner_id` 保持 NULL，一律视为系统全局全员可见，不强制回填到某用户。
- **私有回退不清理数据**：Agent 改回私有后，别人遗留的会话/记忆保留，仅入口隐藏（测试数据可保留）。
- **删除入口**：owner 在侧边栏与对话页可见可删；admin 因不可见他人私有而不暴露删除入口（兜底接口仍保留）；默认 Agent 不可删。
- **工具链路**：对话内 `create_agent` / `list_agents` 一起按归属解析身份；工具上下文只带 `thread.userId`、不带 role，故工具内不做 admin 豁免，admin 跨用户管理只在 HTTP 路由层开放。
- **本期不做**：共享 Agent 的「另存为我的」；按钮级之外的细粒度权限沿用既有模型。

## 数据模型

`vico/server/src/db/schema.ts`，迁移 `drizzle/0027_agent_ownership.sql`：

- `agents.owner_id` `text`：归属用户 id；`NULL` = 系统全局（默认 Agent + 存量 Agent）。
- `agents.is_shared` `integer`：`0` 私有 / `1` 共享；`owner_id` 为 NULL 时该字段恒可见，不参与判定。

存量行 `owner_id` 默认 NULL，无需回填 `is_shared`。

## 可见性 / 可写规则

`services/agent/agent-manager.ts`：

- `canView(agent, caller)`：`owner_id === null` 或 `owner_id === caller.userId` 或 `is_shared === 1`。**私有 Agent 仅归属人可见，admin 也不豁免**——admin 不在列表/详情看到他人私有。
- `canWrite(agent, caller)`：`role === 'admin'`（兜底管理），或 `owner_id !== null && owner_id === caller.userId`。系统全局（owner_id 为 NULL）仅 admin 可写。可见性与管理权解耦：admin 看不到但后端接口保留强制写/删兜底。
- `decorate(agent, caller)`：派生 `is_owner`（当前调用者是否为归属人；系统全局为 false）。
- `list(caller)` 按可见性过滤；`getById(id, caller?)` 可选可见性拦截（不可见返回 null，路由映射 404）。
- `create / update / remove / replaceCards / replaceKnowledge` 均先查归属，不可写抛 `Error('Forbidden')`（路由映射 403）；`update` 内 `is_shared` 布尔转 0/1 落库。

## 后端链路

- 路由 `api/agents.ts` 11 个端点定性：
  - 读（列表 / 详情 / 主对话 / memory 读写 / cards 读）：按可见性放行。
  - 写（PATCH / DELETE / cards PUT / knowledge PUT）：传 caller 做 owner 或 admin 校验；`Forbidden`→403、`Agent not found`→404。
  - Zod 校验失败统一映射 400（`Invalid payload`），不再冒泡成 500。
- 定时任务：`api/scheduled-tasks.ts` 的 Agent 列表 / 详情按当前用户可见性过滤（`loadAgentNames(caller)`、`getById(..., auth)`）；`list-scheduled-tasks-tool.ts` 同步传 caller。
- 工具身份解析：`agent/tools/agent-tool-support.ts` 的 `resolveAgentCaller(ctx)`，从 `ctx.session.thread.userId` 取身份，角色固定 `'user'`。
  - `create-agent-tool`：新建写 owner，更新先 `getById` 校验归属；不传共享字段（工具内不暴露共享切换）。
  - `list-agents-tool`：`list(caller)` 按可见性返回。

## 前端链路

- 类型：`web/src/types/models.ts`、`AgentEditDialog.tsx`、`AgentSettingsPanel.tsx` 的 `PanelAgent` 补 `owner_id / is_shared / is_owner`。
- 侧边栏 `components/layout/Sidebar.tsx`：
  - `canManage = isAdmin || agent.is_owner`，编辑 / 删除按钮按此显隐；共享 Agent 用 `Share2` 图标标识。
  - 删除走 `AlertDialog` 确认，DELETE `/agents/:id`。
- 编辑弹窗 `pages/agents/AgentEditDialog.tsx`：个人 Agent 展示「共享给其他成员」勾选；系统全局（`owner_id == null`）隐藏开关；提交 body 仅个人 Agent 带 `is_shared`（布尔）。
- 对话内面板只读化（非 owner 非 admin 隐藏 / 禁用写入口）：
  - `AgentHomeTab`：齿轮 / 删除菜单按 `canWrite` 显隐；卡片区传 `readOnly`。
  - `cards/AgentCardsSection`：只读隐藏添加卡、单卡菜单（配置/尺寸/删除）、拖拽手柄与高度把手。
  - `AgentPromptPanel`：只读强制阅读态，隐藏阅读/编辑切换与双击编辑。
  - `AgentSettingsPanel`：`canWrite` 控制行展开、名称/头像/模型/温度/步数/检索/开关/知识库/语音等全部写控件 disabled；`PromptPanel` 透传 `readOnly`。
- i18n 三语言（zh-CN / zh-TW / en）`agents.json` 补 `deleteAgent` / `deleteAgentDesc` / `sharedToMembers`；删除确认复用 `common:cancel / deleting / confirmDelete / save`。

## 关键决策与踩坑

- **工具内不豁免 admin**：工具上下文（`TurnSession`）不带角色，只有 `thread.userId`；若后续要让对话工具内 admin 也能改他人 Agent，需把 role 透传进 `thread.metadata` 或 `TurnSession`。
- **可见性 404 与可写 403 区分**：不可见资源（他人私有）详情/读接口返回 404，避免泄露存在性；已可见但不可写返回 403。
- **可见性与管理权解耦**：`canView` 不按 admin 豁免（私有仅本人可见），`canWrite` 仍保留 admin 兜底。两者独立判断，不要把 admin 豁免写进 `canView`；否则 admin 会在列表暴露他人私有，与「私有隔离」口径冲突。
- **is_shared 契约为布尔**：前端 / 工具传布尔，落库转 0/1；传 0/1 数字会被 Zod 拒为 400。schema 与 manager 归一在 `update` 内完成。
- **前端只读化是体验层兜底**：后端写端点已 403 兜底；隐藏可点控件是为避免访客看到可点按钮、点击才报错。入口（齿轮）隐藏后深层面板本不可达，面板内 disabled 为双保险。
- **存量不回填**：迁移只加列，存量 `owner_id = NULL` 即全局可见；不要在迁移里把存量归到 admin 或某测试用户。
