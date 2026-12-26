# 远程执行环境 M2–M4 实现说明

承接 `docs/feature/remote-execution-environments.md`（设计稿）与 `docs/insights/remote-execution-m0-m1.md`（前两个里程碑）。这篇只记「实际怎么落的、哪儿和设计稿不一样、为什么」。

## 一、一句话结构

```text
chat 请求 body.config.executionEnvId
  → chat.ts 写 thread.metadata.executionEnvId（会话事实来源）
  → ToolExecutor.execute() 读 metadata，包一层 withExecutionEnv(envId, …)
  → bash / fs 工具持有的 ExecutionRouter 门面在调用时 resolve()
  → envId 为空 → 本机执行器；有 envId → HubExecutionSource → ExecHub 通道
  → RemoteCommandExecutor / RemoteFilesystem 走 wire 反向 RPC 到 daemon
```

## 二、与设计稿的三处偏离

| 设计稿 | 实现 | 原因 |
| --- | --- | --- |
| 新增 `thread.execution_env_id` 列 | `thread.metadata.executionEnvId` | `thread.metadata` 本就是扩展位（`workspace` 就在里面，`resolveThread` 已有回写模式），免一次迁移；键常量 `EXECUTION_ENV_METADATA_KEY` 放 `@vico/utils`，写入方/读取方共用同一个字符串 |
| `RoutingFilesystem` / `RoutingCommandExecutor` 放配置段所在包 | 新包 `@vico/execution` | boot 要注册路由器、server 要注入远端来源，两边都得依赖它；单独成包避免 boot ↔ server 互相引 |
| 不做任何路径映射，靠 prompt 让模型拼远端路径 | 曾先做过一版按「工作区相对位置」换算（`toRemotePath`），**后删除** | 换算是在替用户猜：路径落在 master 工作区之外时会被静默折到远端根目录，界面说 A、实际访问 B。最终口径是不换算——会话 `workspace` 本身就是目标机器上的目录，模型由系统提示拿到它 |

## 三、关键实现点

### 3.1 为什么必须运行时解析

`tools` token 在 boot 时由 `buildTools({filesystem, shellTool, …})` 一次性装配，是容器级单例；而执行环境每轮对话才确定。所以 `bash` / `filesystem` 工具不能各存一份，只能持有门面，把「哪台机器」推迟到调用时：

- `packages/execution/src/router.ts`：`ExecutionRouter` 的 `bash` / `fs` 都是门面，每次调用 `resolve()`，**不缓存绑定**——机器中途掉线时下一条命令立刻失败，而不是往死通道写。
- `packages/boot/src/providers/bash-provider.ts`：注册 `executionRouter`，`shellTool` 传 `executor: router.bash`（`createShellTool` 新增 `executor` 选项，给定后不再自行探测本地 shell，避免和路由器的判断打架）。
- `packages/boot/src/providers/fs-provider.ts`：`filesystem` 直接返回 `get('executionRouter').fs`。

### 3.2 上下文怎么传

`AsyncLocalStorage` 放 `@vico/utils`（零依赖叶子包），`@vico/tool` 只多一个 `@vico/utils` 依赖，不必为了 ALS 把 bash / fs 拉进框架层。

收口点只有一处：`ToolExecutor.execute()`。工具的所有副作用都经过它，所以「只在工具执行边界包一层」就够了，不用在 agent stream 外面套——`stream()` 的 `start` 是同步启动的，包在外层反而更难保证覆盖范围正确。

```ts
const output = await withExecutionEnv(executionEnvIdOf(ctx), () => tool.execute(call, ctx));
```

`executionEnvIdOf` 对 `ctx.session` / `thread` / metadata 全程可选链：平台型工具和测试里的轻量上下文没有完整会话，按本机执行，而不是抛异常。

### 3.3 远端来源与后注入

DI 容器 `register` 遇到重复 token 直接抛 `Duplicate registration`，没有覆盖机制。因此 `executionRouter` 是一个**可变持有者**：boot 建好路由器（本机侧 = `bash.backend` 决定的 local 或 SSH 执行器 + `localFilesystem`），server 在自己的 `boot` 钩子里 `setSource(new HubExecutionSource(...))`。不注入等价「只能本机执行」。

`HubExecutionSource` 只做两件事：按 `envId` 找通道、按「envId + 通道引用」缓存绑定（daemon 重连后通道对象变了就重建）。路径原样透传给执行侧，不做换算。

### 3.4 远端不可用必须显式报错

`ExecutionEnvUnavailableError`（`code = 'ENV_OFFLINE'`）的文案直接告诉用户怎么办：daemon 没连上、去那台机器启动它、或者切回本机。**绝不静默退回本机执行**——否则用户以为命令跑在远端，实际动了 master 的文件。

`RouterCommandExecutor.execute` 特意写成 `async`：目标解析失败要以 reject 抛给调用方，同步抛会绕过调用链上的 `await` / `finally`。

### 3.5 文件树跟着执行环境走

`vico/server/src/api/fs.ts` 原先直接 `node:fs` 读写本机磁盘，绕过了 `filesystem` token ——
于是出现「agent 在 slave 上改文件、右侧文件树显示 master 的文件」这种自相矛盾。现在：

- 所有 thread 维度的 fs 路由都经 `withThreadFs(threadId, …)`：按 `thread.metadata.executionEnvId`
  包 `withExecutionEnv`，实现从 `filesystem` token（执行路由器门面）取，
  `ENV_OFFLINE` 由路由层统一处理；
- `ENV_OFFLINE` 映射成 **503**（不是 500）：它是「目标机器没连上」，前端据此提示启动 daemon；
- `NOT_FOUND` / `ENOENT` → 404，`OUTSIDE_WORKSPACE` → 403；
- 新增会话的 `/api/v1/fs/browse`（无 threadId）固定走本机——那时还没有会话，也就没有执行环境。

**终端仍是本机**：`node-pty` 派生在 master 进程里，没法跟着会话切机器。远端会话时
`TerminalView` 顶部显示一条明确提示，不做假装。

### 3.6 跨机文件不搬，就明说

两台机器各有一份工作区，文件**不会**同步。这一版不做同步（代价远大于收益），做法是把这件事
在三个位置说清楚，而不是等用户撞上 ENOENT：

- **执行环境选择器**：选中远端后，面板底部多一行说明——工作区是那台机器上的目录，
  切换后需确认路径存在、本机文件不同步、终端仍在 master；
- **文件树工具条**：远端会话时在路径前加一枚机器名徽标（悬停给出该机的家目录），
  避免「路径是 master 的、内容是远端」看起来像 bug；
- **报错就是字面意思**：不做换算，所以 `ENOENT` 不再需要额外解释；唯一的补充是终端——
  workspace 指向本机不存在的目录时，`api/ws/terminal.ts` 在 attach 前 `existsSync` 一次，
  直接回一条可读原因（否则只有一句难懂的 spawn 失败）。

### 3.6.1 平台提示：只补一条事实

mac 与 linux 的 CLI 差异（GNU `sed -i` 要 `-i`、BSD 要 `-i ''`，`date`/`stat` 参数也不同）
会让模型写错指令，所以系统提示里补一句「命令跑在什么系统上」：

- 落点是 server 自己的 `ExecutionEnvProcessor`（`vico/server/src/agent/execution-env-processor.ts`，
  走 `agent.context-processor` 标签，`priority = HIGH - 95` 紧跟 workspace 说明）。
  没塞进 `packages/context` 的 `SystemPromptProcessor`，因为它只有 `ctx.session.workspace`，
  要拿平台就得给 `TurnSession` 加字段、改公共契约，收益不值。
- 平台来源：远端取 `ExecHub.envOf(envId).platform`（daemon 上报的 `os.platform()`）；
  本机取 `process.platform`；envId 从 `ctx.session.thread.metadata.executionEnvId` 读。
- 该环境不在线时不写 section——工具层会抛 `ENV_OFFLINE`，多说一句平台反而像「它可用」。

### 3.7 取消

`CommandExecutor.execute(command, options?: { signal })`。本地实现忽略；`bash-tool` 固定传 `ctx.signal`，`RemoteCommandExecutor` abort 时发 `bash.cancel`（复用 wire 请求 id，对应执行侧 `ProcessRunner` 的键）。

## 四、前端（M4）

| 位置 | 文件 | 行为 |
| --- | --- | --- |
| composer 选择器 | `web/src/components/assistant-ui/execution-env-selector-action.tsx` | 固定「本机」+ 在线远端；打开时才拉 `/exec/environments`（在线是瞬时快照，提前拉只会过期）；选中值经 modelContext 下发 `config.executionEnvId` |
| 选择状态 | `web/src/stores/execution-env-selection.ts` | 只是界面当前选择；打开已有会话时用 `thread.metadata.executionEnvId` 回填 |
| 设备管理 | `web/src/pages/settings/ExecutionDevicesCard.tsx` | 设置 → 通用：新建设备（返回 token 一次）、展示可直接复制的 `vico-daemon` 启动命令、吊销 |
| API 层 | `web/src/api/exec.ts` | 与 `vico/server/src/api/exec-environments.ts` 一一对应 |

选择器只列在线环境：离线机器选了也执行不了，多一个必然报错的选项没有价值。

## 五、验证

```bash
packages/execution  → tsc 通过；vitest 5 passed（本机/远端切换、ENV_OFFLINE、中途下线、setSource 后注入）
packages/tool       → tsc 通过；vitest 12 passed
packages/bash       → vitest 25 passed
packages/{wire,bash-remote,fs-remote} → 分别 12 / 7 / 6 passed
vico/server         → tsc 通过；vitest 316 passed（40 files）
vico/web            → tsc 通过
```

未做：真机端到端（需要一台机器起 daemon 并把 token 填进设置）。本机 GUI 权限缺失，前端改动只做了源码与类型层面的静态核对，没有点开验证。
