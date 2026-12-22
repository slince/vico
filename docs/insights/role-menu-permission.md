# 角色与菜单权限（自定义角色 + 成员授权）

## 背景

早期权限只有内置两档：`user.role = 'admin' | 'user'`，前端侧边栏与设置页菜单用写死的
`adminOnly` 过滤，后端管理接口用 `requireAdmin` 兜底。本次按产品口径引入**自定义角色**：
管理员创建角色并勾选菜单权限，把角色授予成员；一个成员可叠加多个角色，权限取并集；
未绑任何角色的成员业务菜单全部隐藏。

## 口径与边界（对齐结论）

- **内置超级管理员不落库**：`user.role === 'admin'` 在代码层特判为全权限，不可被编辑/删除。
- **多角色叠加**：成员 ↔ 角色 多对多，可见权限 = 各角色权限并集。
- **本期只做前端菜单可见性控制**：不做按钮级权限；后端不按菜单权限逐路由兜底（管理接口仍沿用 `requireAdmin`）。
- **仅 admin 可见项**：`settings.users`（用户管理）、`settings.roles`（角色管理）只对内建 admin 开放，
  不进入自定义角色的可勾选清单。
- **成员可编辑范围**：管理员可改姓名、邮箱、重置密码（无需旧密码、≥8 位）、分配角色；**用户名不可改**。
- **角色删除守卫**：角色仍绑定给成员时禁止删除（409），需先解绑。
- **未绑角色成员**：除退出登录外看不到任何业务菜单。

## 数据模型

业务表（`vico/server/src/db/schema.ts`），迁移 `drizzle/0026_roles.sql`：

- `roles`：`id` / `name` / `description` / `permissions`（JSON 权限 key 数组）/ `created_at` / `updated_at`。
- `user_roles`：`user_id` + `role_id` 联合主键，外键均 `ON DELETE CASCADE`。

`permissions` 存 JSON 字符串，读取时 `JSON.parse` + 白名单过滤，脏数据回退空数组。

## 权限契约（前后端共享命名）

后端 `services/authorization/permissions.ts`，前端 `web/src/lib/permissions.ts`，key 命名必须一致：

| 分组 | 权限 key |
|---|---|
| 主菜单 | `dashboard` `apps` `tasks` `agents` `chat` |
| 设置子菜单（可授予） | `settings.general` `settings.models` `settings.threads` `settings.skills` `settings.knowledge` |
| 仅 admin | `settings.users` `settings.roles` |

`GRANTABLE_PERMISSIONS` 剔除 admin-only 项，角色保存时再过滤一遍，防止越权写入 `settings.users/roles`。

## 后端链路

- 服务：`services/authorization/authorization-manager.ts`（`AuthorizationManager`），注册到容器 token
  `authorizationManager`（`tokens.ts` + `providers/services-provider.ts`）。
  - 角色 CRUD；`deleteRole` 先查 `user_roles` 绑定数，>0 抛 `AuthorizationError(409)`。
  - `setUserRoles` 先清旧关联再批量写入；无效角色 id 忽略。
  - `updateUser`：邮箱查重（排除自身）、密码重置写/更新 `account` 凭证、角色替换；用户名不在入参内。
  - `getUserPermissions(userId, role)`：admin 返回全量；普通用户聚合绑定角色 permissions 并集。
- 路由：
  - `api/roles.ts`：`GET/POST/PATCH/DELETE /api/v1/roles`，全部 `requireAdmin`。
  - `api/users.ts`：`GET /users`（带角色）、`POST /users`、`PATCH /users/:id`（编辑成员）、`DELETE /users/:id`。
  - `api/auth.ts`：`GET /api/v1/auth/me` 额外返回 `permissions`（并集 / 全量）。
- 业务错误用 `AuthorizationError(status, message)`，状态码收窄为 `400 | 403 | 404 | 409`，路由层捕获映射 HTTP 响应；其余异常冒泡到 `onError`。

## 前端链路

- `hooks/use-auth.tsx`：登录态之外维护 `permissions`；挂载 / 登录后拉 `/auth/me` 回填，登出清空。
- 菜单过滤：
  - 侧边栏主菜单 `navItems`、设置子菜单 `settingsItems`、`SettingsLayout` 导航，均按 `permissions.includes(permission)` 过滤。
  - 深层路由归属对应主菜单：`/agents/:id` → `agents`，`/apps/:appId` → `apps`，`/tasks/:id` → `tasks`，`/knowledge/:id` → `knowledge`。
- 用户管理页双 Tab（`pages/settings/UserManagement.tsx`）：
  - 成员 Tab：`MemberList` + `AddUserDialog` + `EditMemberDialog`（姓名/邮箱/重置密码/多选角色，用户名只读）。
  - 角色 Tab：`RoleList` + `RoleDialog`（分组勾选主菜单 / 设置菜单权限）。

## 关键决策与踩坑

- **角色表不设内置标记列**：内建 admin 由 `user.role` 特判，`roles` 表里全部是自定义角色，删除规则统一为「被绑定即禁删」。
- **权限白名单双写**：后端 `permissions.ts` 与前端 `lib/permissions.ts` 各维护一份 key 清单（前后端不共享包），新增权限项需同步两侧。
- **Drizzle 迁移**：手写 SQL 文件 + `meta/_journal.json` 登记条目；新表同时补 `schema.ts` 定义与 `schema-index.ts` 导出。
- **better-auth 附加字段风险**：`role` 是 additionalField，框架 `update-user` 端点理论上可写附加字段；本期后端管理接口走自研路由、不依赖该端点。后续若开放用户自助改资料，需在服务端过滤不可写字段（尤其 `role`）。
- **未绑角色的回退**：`/settings?section=` 无权时回退 `general`；前端隐藏为主，直接敲 URL 本期不做 403 兜底。
