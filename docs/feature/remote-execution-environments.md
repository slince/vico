# 远程执行环境：local / remote 执行器与 daemon

> 状态：**设计稿，尚未实现**。校准时间 2026-12-26。
> 依据的现有代码：`packages/bash` 的 `CommandExecutor`、`packages/fs` 的 `Filesystem`、`packages/bash-ssh`、`packages/boot` 的 provider 装配、`vico/server` 的 Hono + `wss`。

## 一、要解决的问题

桌面模式下，用户在对话里需要**选择这条会话在哪台机器上执行**：本机，或者注册在 master 上的另一台机器（典型是 NAT 后面的自己的桌面机 / 云主机）。

已定的前提（前面的方案讨论结论，不在本文重新论证）：

- 模型调用恒定经 master 代理，模型配置与密钥不出 master。
- loop 可能跑在发起端 desktop 上，工具执行却要落到别的机器上 —— 两者解耦。
- 执行机通常**不可被连接**（NAT / 防火墙 / 只监听 127.0.0.1）。
- 会话记录跟随 loop host 的库；会话正文不回传 master。

## 二、五个关键判断

1. **不造新抽象**。命令走 `CommandExecutor`，文件走 `Filesystem`。这两个端口已存在，`packages/bash-ssh` 已经证明「远程实现作为接口实现」这条路在本仓库成立。
2. **连接方向由执行方拨出**。NAT 后面的机器只能自己出站，所以是 daemon 主动连 master，master 在这条已有连接上发指令（反向 RPC，同 `ssh -R` / frp / ngrok 一类）。
3. **一元 RPC，不做流式**。现状 `CommandExecutor.execute()` 返回完整 `CommandResult`，第一版不改这个契约；大输出靠截断 + 溢出落文件。好处是绕开「流式中断后续传」这个最难的坑。
4. **命令与文件必须指向同一个环境**。不能出现「在 A 跑命令、读 B 的文件」。因此两者共用一份 `execution` 配置、一条通道。
5. **安全在执行侧也要兜一道**。调用侧有 `withPolicy()`，但执行侧不能假设调用侧一定放了合法命令。

## 三、名词

| 名词 | 含义 |
|---|---|
| **loop host** | 跑 `LoopAgent`、调模型的进程。桌面端就是它自己那份 server 子进程 |
| **env** | 一个可被选择的执行环境。有 `env_id`、显示名、平台、能力清单 |
| **daemon** | 跑在「不可被连接的机器」上的常驻进程，出站连 master，提供 bash / fs 执行 |
| **hub** | master 侧接受连接的入口。维护 `env_id → socket` 的内存注册表 |
| **wire** | 双端共用的消息信封与 RPC 机制 |

一台机器可以同时是 loop host 和 daemon：自己跑 server 做本地执行，同时挂一条出站 WS 供别人借用。两者互不干扰。

## 四、现状盘点（代码事实）

| 位置 | 事实 |
|---|---|
| `packages/bash/src/executor.ts` | `CommandExecutor.execute(command: Command): Promise<CommandResult>`，**单方法、一元返回** |
| `packages/bash/src/command.ts` | `Command` = `{raw, segments, cwd?, timeout, env?}`；`CommandResult` = `{stdout, stderr, exitCode, durationMs, timedOut?, blocked?, blockReason?}` |
| `packages/bash/src/local-executor.ts` | `LocalCommandExecutor`，`spawn` + `bash -c`，超时靠 `spawn` 的 `timeout` |
| `packages/bash/src/policy.ts` | `withPolicy(executor, policy)` 在执行前拦截，产出 `blocked` 结果 |
| `packages/bash-ssh/src/ssh-executor.ts` | `SshCommandExecutor implements CommandExecutor`；`buildRemoteCommand()` 把 cwd/env 拼成 `export K='v'; cd 'x' && cmd` |
| `packages/fs/src/filesystem.ts` | 抽象类，8 个方法：`readFile` / `readTextFile` / `writeFile` / `readDir` / `mkdir` / `exists` / `stat` / `unlink`。二进制统一 `Uint8Array` |
| `packages/fs/src/local-filesystem.ts` | 唯一实现 |
| `packages/boot/src/providers/bash-provider.ts` | `bash.backend` 已支持 `local` / `ssh`，注册 `shellTool` |
| `packages/boot/src/providers/fs-provider.ts` | 注册 `workspace`（单例路径）、`filesystem`（单例）、`fsToolSelectionProcessor` |
| `vico/server/src/app.ts` | `export const wss = new WebSocketServer({ noServer: true })`；`/api/v1/*` 有 session 守卫；`registerWsRoutes(app, upgradeWebSocket)` |
| `vico/server/src/index.ts` | `serve({ fetch, port, hostname, websocket: { server: wss } })` |
| `vico/server/src/api/ws/terminal.ts` | 已有先例：`/api/v1/threads/:threadId/terminal/:terminalId` 在服务器这台机器上跑 PTY，靠 session cookie 通过 `/api/v1/*` 守卫 |

结论：WS 基础设施、鉴权中间件、远程执行器模式都已具备，**不需要新端口、不需要新进程模型**。

## 五、包设计

新增 4 个包，依赖方向单向，不引入环。

| 包 | 职责 | 依赖 |
|---|---|---|
| `@vico/wire` | 协议层，零业务依赖。信封类型、方法名常量、编解码、版本号；两个入口：`./client`（建连、`callId → promise` 关联、超时、重连）与 `./server`（接连接、鉴权、路由 handler、并发上限）。**双向对称 RPC**：两端都能发 `req` | `ws` |
| `@vico/bash-remote` | `RemoteCommandExecutor implements CommandExecutor`，`Command` → `bash.exec` RPC → `CommandResult`；含输出截断策略 | `@vico/bash`、`@vico/wire` |
| `@vico/fs-remote` | `RemoteFilesystem extends Filesystem`，8 个方法逐一映射；二进制 base64 + 大小上限 | `@vico/fs`、`@vico/wire` |
| `@vico/daemon` | 常驻执行端：出站连 hub、注册与心跳、重连、把 RPC 落到 `LocalCommandExecutor` + `LocalFilesystem`、工作区白名单、并发与超时强杀。提供 CLI 入口 | `@vico/wire`、`@vico/bash`、`@vico/fs` |

```
packages/wire/
├── package.json          # name @vico/wire；deps: ws
└── src/
    ├── protocol.ts       # 信封类型、method 常量、错误码、PROTOCOL_VERSION
    ├── codec.ts          # JSON 编解码 + base64 二进制
    ├── client.ts         # 建连 / call() / callId 关联 / 超时 / 重连
    ├── server.ts         # accept / 鉴权钩子 / handler 路由 / 并发上限
    └── index.ts          # 共享类型出口

packages/bash-remote/     # remote-executor.ts + truncate.ts + index.ts
packages/fs-remote/       # remote-filesystem.ts + index.ts
packages/daemon/          # cli.ts + daemon.ts + whitelist.ts + index.ts
```

设计取舍：

- **`wire` 的 client / server 放同一包、分两个入口**：避免 daemon 反向依赖服务端逻辑，同时共用信封定义（否则两份定义必然漂移）。
- **不复用 `bash-ssh`**：它要求目标机开 SSH、要凭据、没有文件通道、过不了 NAT。而且它得把 `cwd`/`env` 拼成 shell 字符串（`buildRemoteCommand` 那套引号转义），WS 直接传 `raw` 与结构化字段更干净。
- **`bash-remote` / `fs-remote` 不合并**：依赖不同、职责不同，与仓库里 `bash-ssh` 独立成包的惯例一致。

## 六、协议

### 6.1 信封

```ts
type Frame =
  | { t: 'req';   id: string; method: string; params: unknown }
  | { t: 'res';   id: string; ok: true;  result: unknown }
  | { t: 'res';   id: string; ok: false; error: WireError }
  | { t: 'hello'; role: 'daemon' | 'client'; env: EnvInfo; version: number; token?: string }
  | { t: 'hello-ok'; envId: string; version: number }
  | { t: 'ping' } | { t: 'pong' };
```

`hello` 是唯一有方向差异的帧（只剩注册信息），之后完全对称：双方都能发 `req`，各自维护 `id → pending` 表。

首帧 `hello` 里的 `role` 决定 hub 侧行为：

- `role: 'daemon'`：登记 `env_id → socket`，连接长期保留，hub 可以向它发 `req`（这就是「master 的 loop 执行到我的桌面机」）。
- `role: 'client'`：临时连接，对端想用 master 这台机器执行；hub 把收到的 `req` 交给本机 local 执行器，用完即可关闭。

两个方向共用一套协议，hub 与 daemon 的差异只在「谁先发 req」。

### 6.2 方法表

```
bash.exec     { cmd, cwd?, env?, timeoutMs }   → { stdout, stderr, exitCode, durationMs,
                                                   timedOut?, truncated?, overflowPath? }
bash.cancel   { id }                            → { ok }
fs.readFile   { path }                          → { dataBase64 }
fs.readText   { path }                          → { text }
fs.writeFile  { path, dataBase64? | text? }     → { ok }
fs.readDir    { path }                          → { entries: DirEntry[] }
fs.mkdir      { path, recursive? }              → { ok }
fs.exists     { path }                          → { exists }
fs.stat       { path }                          → { stat: FileStat }
fs.unlink     { path }                          → { ok }
env.info      {}                                → { platform, home, workspaceRoot, capabilities[], version }
pty.attach    { sid, cwd?, cols?, rows? }      → { sid, snapshot, gen, cols, rows, created }
pty.resize    { sid, cols, rows }              → { ok }
pty.detach    { sid }                          → { ok }
pty.close     { sid }                          → { ok }
```

### 6.3 错误码

```ts
type WireError = { code: string; message: string };
```

`code` 必须能区分到「上层能给出有意义提示」的粒度：

| code | 场景 |
|---|---|
| `OUTSIDE_WORKSPACE` | 路径越出白名单 |
| `NOT_FOUND` | 文件 / 目录不存在 |
| `TIMEOUT` | 命令超时被强杀 |
| `BLOCKED` | 被执行侧策略拦截 |
| `PERMISSION_DENIED` | 操作系统拒绝访问（`EACCES` / `EPERM`） |
| `CANCELLED` | 收到 `bash.cancel` |
| `UNAUTHORIZED` | token 无效或已吊销 |
| `ENV_OFFLINE` | 目标环境无活连接 |
| `RPC_TIMEOUT` | 请求发出后对端未在约定时间内响应 |
| `PROTOCOL_VERSION` | 版本不兼容 |
| `UNKNOWN_METHOD` | 方法未注册 |
| `INTERNAL` | 其余 |

### 6.4 版本协商

`hello` / `hello-ok` 各带 `version`。不兼容时 hub 回 `hello-ok` 以外的方式直接关闭，并记录原因 —— 不允许「半死不活地连上然后每条命令都失败」。daemon 侧收到不兼容要打日志并停止重连（否则形成无限重连风暴）。

### 6.5 心跳与重连

- daemon 每 15s 发 `ping`；hub 30s 内没收到任何帧则认定死连接，主动 close 并从注册表移除。
- daemon 断线后指数退避重连（1s → 2s → 4s … 上限 30s），重连后重新 `hello` 注册。
- **重连不重放**：断了就断了，进行中的 `req` 全部 reject（`ENV_OFFLINE`）。命令可能在远端跑了一半 —— 不做续传，不做猜测，让上层重新发起。这是选一元 RPC 换来的简单性。
- 进程重启后 hub 的内存注册表清空，靠 daemon 重连自愈，因此**在线状态不落库**，只把 `last_seen` 写回 DB。

### 6.6 并发与幂等

- 单连接默认最多 8 个在途 `req`，超出在 hub 侧排队（有界队列，满了回 `INTERNAL`，不无限堆）。
- `bash.exec` 不可幂等，**不做自动重试**。重连后如果上层要重试，由上层决定。
- `fs.*` 里 `writeFile` / `unlink` / `mkdir` 天然幂等，可选重试；第一版一律不自动重试，保持行为统一。

### 6.7 输出截断

`RemoteCommandExecutor` 侧（调用方）处理，daemon 只回原始结果：

- 单路输出上限 1MB（stdout / stderr 各自计）。
- 超限时**保留头部 + 尾部各 1/4，中间省略**，并在结果里标 `truncated: true`。
- 完整输出由 daemon 落到 `<workspace>/.tmp/exec/<id>.log`，把路径放进 `overflowPath`，让模型自己去读。
- 尾部保留是必要的：编译错误、测试结论几乎都在最后几行。

### 6.8 字节流与远端终端（pty）

`req` / `res` 只承载结构化一问一答；**大块内容与长会话走独立的 `stream-*` 帧**，两条线互不占用：

- `stream-open{id}` / `stream-chunk{id,len}`+二进制 / `stream-chunk{id,text}` / `stream-end{id}` / `stream-ack{id,bytes}`。
- 流名 `id` 由发起方决定，与 `req` 无关；两端都能开流，一条连接上可同时多条、方向互不相干。
- 背压是**每流独立的字节窗口**（缺省 1 MiB）+ 累计 ack；窗口满则 `write` 挂起，压力顺着「暂停读 pty → 管道满 → 子进程阻塞」传下去。
- 边界错误（裸二进制、长度不符、未知流）一律 `close(1002)`。

终端建在流之上，方法表见 6.2。三类流的命名由 `@vico/wire` 统一提供：

| 流 | 谁开 | 内容 |
|---|---|---|
| `pty.in:<sid>` | 调用方 | 用户输入（文本或字节） |
| `pty.out:<sid>:<gen>` | 执行侧 | pty 输出，`gen` 每次 attach 自增，旧的自动作废 |
| `pty.exit:<sid>:<gen>` | 执行侧 | 一次性，一个 JSON 块 `{ code, message? }` |

几个刻意的取舍：

- **`pty.attach` 兼新建与接管**：`sid` 不存在就 spawn，存在就复用并回放屏幕快照，重连不需要额外「打开」方法。
- **屏幕真相在执行侧**：daemon 持有 pty + headless 屏幕，master 只是转发字节，自身不存终端状态。master 重启不杀终端。
- **单 attach**：同一个 `sid` 只承认最新一代输出流，第二个 attach 顶掉第一个（不支持多人同看同一终端）。
- **退出走独立流**：终端字节流保持原样透传，退出码与原因不塞进数据里（类比 HTTP trailer）。
- **保活**：浏览器断开只是 `pty.detach`，pty 不杀；无连接 30 分钟后由执行侧空闲回收。
- 能力上报用 `pty`（旧名 `screen` 已废弃），没有该能力的执行环境不提供终端入口。

## 七、生命周期

```
daemon                          hub (master)                    loop host
  │                                │                              │
  ├── WS connect ─────────────────►│                              │
  ├── hello{role:daemon, env} ────►│                              │
  │◄──────────────── hello-ok ─────┤  env_id → socket 记入内存     │
  │                                │                              │
  ├── ping ───────────────────────►│                              │
  │◄─────────────────────── pong ──┤                              │
  │                                │◄── 会话绑定 env_id ───────────┤
  │                                │                              │
  │◄──── req bash.exec ────────────┤◄── RemoteCommandExecutor ────┤
  ├── spawn + 收集 ────┐            │                              │
  │                    └── 完成     │                              │
  ├──── res{result} ───────────────►├── CommandResult ────────────►│
  │                                │                              │
  ├── (断线) ──────────────────────►│  env 置离线, 在途 req reject   │
  ├── 重连 + hello ────────────────►│  重新登记                    │
```

## 八、装配与配置

### 8.1 配置段

新增合并的 `execution` 段，**同时喂给 bash 与 fs**，禁止分开配置：

```yaml
execution:
  mode: local | remote        # 会话级别可被覆盖
  remote:
    endpoint: wss://master/api/v1/exec/channel
    token: <device-token>
    env_id: taosikai-macbook
  accept:                     # hub 侧：是否允许别人在我这台机器上执行
    enabled: false            # 默认关
```

`accept.enabled` 与「局域网访问」是两个独立开关。前者意味着「本机成为远程命令执行端点」，必须单独授权、默认关闭。

### 8.2 按会话切换：ALS + 路由包装

`Filesystem` 与 `CommandExecutor` 的方法签名里没有 threadId，不能靠参数分发。做法是 **`AsyncLocalStorage` 携带当前 `env_id`**，在 turn 开始时设置一次，工具代码零改动：

- `@vico/fs` 侧：新增 `RoutingFilesystem extends Filesystem`，每个方法读 ALS 里的 `env_id`，`local` 就转给 `localFilesystem`，否则转给 `RemoteFilesystem`。
- `@vico/bash` 侧：同理 `RoutingCommandExecutor`，套在 `withPolicy()` 里层 —— **策略必须在调用侧先跑**，被拦截的命令根本不该出网。
- `packages/boot` 的 `fs-provider` / `bash-provider` 改为注册路由实现，`execution.mode = local` 时退化为直接返回本地实例（零开销）。
- ALS 的设置点：`vico/server/src/chat/chat.ts` 的 run 入口，`runWithEnv(envId, () => agent.stream(...))`。定时任务等脱离请求链路的入口也要各自设置，否则会落到默认 env。

### 8.3 server 侧 hub

在 `api/ws/router.ts` 注册一条：

```ts
execChannelRoutes(app, upgradeWebSocket);   // GET /api/v1/exec/channel
```

要点：

- 路径在 `/api/v1/*` 下会被 session 守卫拦，但 daemon 客户端是 Node 进程，用 **`Authorization: Bearer <device-token>`** 更合适。因此这条路径要**排除在 session 守卫外**，单独做 token 校验（改 `app.ts` 里守卫的路径判断），token 绑设备、可吊销。
- 连接表放内存（`Map<envId, Conn>`），不落库。
- 复用现有 `wss` 与 `serve({ websocket: { server: wss } })`，不新增端口。

## 九、安全

四道，缺一不可：

1. **准入**：`accept.enabled` 默认关；打开后仍要求 device token，token 由 master 签发、绑定具体设备、可即时吊销。
2. **调用侧策略**：`withPolicy()` 保持在路由执行器的外侧，拦截结果直接返回而不出网。
3. **执行侧白名单**：daemon 强制校验 `cwd` 与所有 fs path 落在 `workspaceRoot` 之内，越界回 `OUTSIDE_WORKSPACE`，**不静默创建目录**。另有一道危险命令兜底（`rm -rf /`、`dd of=/dev/*` 等）。
4. **审计**：每次 `req` 记录 `env_id` / `method` / `bash` 命令行 / 耗时 / 退出码到 master 的流水表。只记元数据，不记文件内容与 stdout 全文。

## 十、非目标（第一版明确不做）

- **流式输出**：`CommandResult` 契约不变，长任务看不到实时日志。
- **路径换算**：不做任何换算，也不为了路径额外注入 prompt。会话的 `workspace` 就是**当前执行环境上那个目录**的绝对路径——它本来就会随会话进入系统提示（`Your current working directory is …`），模型据此产出的路径天然落在目标机器上。用户切了环境但没重选工作区，路径在那台机器上不存在就报错，不替他猜。
- **断线续传 / 重放**：断了就 reject。
- **跨设备文件搬运**：不自动把旧机器上的文件同步到新机器。
- **跨设备会话**：会话仍跟随 loop host 的库。
- **stdio MCP 转移到远端**：MCP 连接仍在 loop host 进程内。
- **多环境并发**：一条会话同时只绑一个 env。
- **技能（skills）跨机下发**：`~/vico/agents/{id}/skills` 由**每台 slave 各自维护**，master 不做统一分发。理由：技能目录里放的是脚本与本地依赖，天然跟机器强绑定；统一分发只会把「A 机装了 B 机缺的依赖」变成新的故障来源。代价是同一 agent 在不同机器上能力可能不一致——这是有意接受的，会话记录里能看到执行环境，排查时据此定位。

## 十一、落地顺序

| 里程碑 | 内容 | 验证方式 |
|---|---|---|
| M1 | `@vico/wire`（信封 + 双向 RPC + 内存 loopback 测试对） | 单测：并发 100 个 call、超时、断线 reject |
| M2 | `@vico/bash-remote` + `@vico/fs-remote` | 对 loopback 跑通全部方法；对着本地 daemon 端到端 |
| M3 | `@vico/daemon` + hub 路由 + token 守卫 | 同机起 daemon，master 侧执行 `ls`、读写文件 |
| M4 | `@vico/execution`（`ExecutionRouter` + ALS 上下文）+ 前端切换器与设备管理 | 同一会话里切 env，命令与文件落在同一台机器 |

> 实际落地时里程碑编号与上表略有出入：四个包 + 取消（M0）→ hub 接入（M1）→ 运行时路由（M2）→ 会话绑定（M3）→ 前端（M4），详见 `docs/insights/remote-execution-m2-m4.md`。

## 十二、风险

- **ALS 断链**：`AsyncLocalStorage` 在异步生成器、脱离 promise 链的定时任务、`setTimeout` 回调里可能丢失上下文，导致落到默认 env —— 表现为「偶发在错误的机器上执行」。当前只在 `ToolExecutor.execute()` 这一处收口（工具执行的全部副作用都经过它），因此风险被压到「工具上下文本身丢失」这一种情况：`tool-executor` 的 `ctx.session` 由引擎逐 call 构造，不跨越游离的异步边界。
- **`cwd` 语义**：`Command.cwd` 是调用侧拼出来的绝对路径，跨机器往往不成立。第一版靠 prompt 注入 + 白名单兜底，错误会以 `OUTSIDE_WORKSPACE` 暴露给模型，需要 prompt 里明确告诉它「换机器后路径会变」。
- **master 成为 RCE 端点**：`accept.enabled` 一旦打开且监听 `0.0.0.0`，任何拿到有效 token 的人都能执行任意命令。开关、token、白名单、审计四道要一起上，不能只做一个开关。
- **一元 RPC 的体验代价**：长命令（`pnpm build`）期间前端只能看到「正在执行」，没有任何进度。第一版接受，但要给 UI 一个明确的计时与「可取消」入口。

## 附：桌面端的形态（master / slave 二选一）

一台桌面只能以一种身份运行，配置在 `~/vico/desktop.json` 的 `mode`：

- **master**：本机起 server，会话/模型/agent 全在本机，其余机器连过来当执行环境。
- **slave**：本机不起 server，窗口加载远端 master；本机只跑 `vico-daemon` 提供 bash 与 fs。

slave 的 daemon 由桌面端托管（菜单与「连接 master」表单页配置），用户不再手抄
`npx vico-daemon ...` 命令；令牌走环境变量传入，配置里的明文只落 `0600` 的 `desktop.json`。

实现细节见 [桌面端主/从模式](../insights/remote-execution-desktop-modes.md)。
