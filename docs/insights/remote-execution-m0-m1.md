# 远程执行环境 M0 / M1 落地说明

> 对应设计稿：`docs/feature/remote-execution-environments.md` | 范围：取消能力 + hub 接入
> 代码为准，本文记录**与设计稿不同或设计稿没写到的决定**。

## M0：取消

`bash.cancel` 的 `id` 直接复用 `bash.exec` 的 wire 请求 id，`ProcessRunner` 用它做键，不需要额外映射协议。

- 不用 `@vico/bash` 的 `LocalCommandExecutor`：它把 `spawn` 句柄留在方法内部，外部拿不到，命令跑起来就停不掉。
- 中断顺序 `SIGTERM` → 3s 后 `SIGKILL`。结果里 `cancelled` 与 `timedOut` **互斥**：同样是信号终止，被取消的命令不该告诉模型「你超时了」。
- 调用侧通过 `channel.call` 新增的 `onRequestId` 拿到 id，`RemoteCommandExecutor.execute(command, { signal })` 在 abort 时发 cancel，并等执行侧返回带 `cancelled: true` 的真实结果（含已产出的部分输出）。
- `daemon.stop()` 会 `cancelAll()`，不留孤儿 shell。

## M1：hub 接入

### 结论先行：`upgradeWebSocket` 走 Hono 中间件

设计稿里「WS 升级要绕开 Hono」的说法是**错的**，实现以代码为准。`@hono/node-server` 的升级流程是：

```
server.on('upgrade') → app.fetch(upgrade 请求) → 中间件 → 路由 hit upgradeWebSocket
                                              → 拿到 waiter → wss.handleUpgrade
                     中间件返回 401 → rejectUpgradeRequest(socket, 401)
```

`vico/server/src/api/ws/terminal.ts` 就是靠 `/api/v1/*` 守卫兜住鉴权、自己一行校验都没写。

因此 exec 通道与 terminal 同构，但**鉴权方式不同**：

| | terminal | exec channel |
|---|---|---|
| 凭据 | 浏览器 cookie | 设备 token（`Authorization: Bearer vcdev_…`） |
| 校验位置 | `/api/v1/*` session 守卫 | 该路径专属中间件（`api/ws/exec-channel.ts`） |
| 400/401 时 | 守卫直接返回 | 中间件返回 → 无人认领 upgrade → `rejectUpgradeRequest` |

`/api/v1/*` 守卫对 `/api/v1/exec/channel` 单点放行（`app.ts`），因为 daemon 本来就没有 cookie。

### 不能自己 `server.on('upgrade')`

`wss` 是 `noServer: true` 的，升级入口归 hono 独占（hono 在 `server.on('upgrade')` 里自己调 `wss.handleUpgrade`）。再加一个监听器会让同一个 socket 被两处 `handleUpgrade`，属于 UB。**exec 通道必须走 `upgradeWebSocket` 路由。**

### `accept()` 不能 await 在 `onOpen` 里

`WireServer.accept()` 内部要等 daemon 的 `hello` 帧。`onOpen` 里 await 它会阻塞 hono 的帧派发，所以是 fire-and-forget + `.catch()` 记账。

唯一的帧时序风险（hello 在 `onOpen` 之前到达被 hono 的 `bufferMessage` 吞掉）实际不存在：hono 注册 buffer 监听器与调用 `onOpen` 在同一个微任务里，而 socket 的 message 事件是宏任务，必然排在后面。

### 设备凭据

新表 `exec_devices`（`drizzle/0030_exec_devices.sql`）：

- `token_hash` 存 sha256，明文只在创建响应里出现一次；
- 吊销是软删除（`revoked_at`），保留审计痕迹，同时立刻让 token 失效；
- `last_env_id` / `last_seen_at` 只是展示「这台机器最近是不是在线」，不参与鉴权。

API：`GET/POST /api/v1/exec/devices`、`DELETE /api/v1/exec/devices/:id`、`GET /api/v1/exec/environments`（只返回当前用户在线注册的环境）。

### envId 归属：wire 之外的规则

`WireServer` 的注册表是 `envId → 通道`，**后连的覆盖先连的**。不补规则的话，B 用户故意上报 A 的 `envId` 就能把 A 的通道顶掉，凭空获得对 A 机器的调用权。

所以 `ExecHub.verify` 里加了一条：`ownerOf(envId)` 存在且不等于当前用户 → 拒绝，回 `UNAUTHORIZED`，且**不告诉对方该 envId 被谁占用**，避免枚举他人环境。同用户重连（换设备 id 也算）允许覆盖。

对应地，`WireServer.accept()` 增加了可选 `peer`（`deviceId` / `ownerId`），`verify(hello, peer)` 用它做归属绑定；注册表随之记录 `ownerId`，并新增 `listByOwner` / `ownerOf`。

## 验证

- `packages/wire` 12 tests、`packages/bash-remote` 7 tests、`packages/daemon` 15 tests 全绿。
- `vico/server` 全量 306 + 3 tests 全绿，其中 `src/api/ws/__tests__/exec-channel.test.ts` 是**真起 HTTP server + 真 WS 升级**的集成测试：有效 token 能完成 hello 握手并注册进 hub；缺 token / 错 token 的升级被拒。

## 尚未做（接下一轮）

- boot provider 的 `bash.backend=remote` / `filesystem_backend=remote`（现在 provider 在 boot 时构建单例 executor，与「按会话选环境」冲突，需要改成运行时 resolver）。
- `thread.execution_env_id` 与会话级 ALS 路由。
- 前端执行环境切换器与设备管理页。
- daemon 随 desktop 打包分发。
