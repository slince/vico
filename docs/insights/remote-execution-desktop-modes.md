# 桌面端：主/从两种运行模式与 daemon 托管

> 关联：[远程执行环境设计稿](../feature/remote-execution-environments.md) ·
> [M0/M1 实现说明](./remote-execution-m0-m1.md) · [M2–M4 实现说明](./remote-execution-m2-m4.md)

## 一句话

一台桌面只能是 **master** 或 **slave**，二选一；slave 模式本机不跑服务端，界面全来自 master，
本机只跑 `vico-daemon` 提供「命令执行 + 文件读写」。这样「会话记录/模型/agent 定义在 master、
执行落到本机」不用做双写，职责也清楚。

## 为什么必须二选一

如果允许「既是 master 又是别人的 slave」，就得回答：本地库和远端库谁是真相、切换执行环境时
agent 定义读哪一份、token 归谁。每个问题都会长出一套双写与冲突合并逻辑。二选一之后：

| | master | slave |
|---|---|---|
| 本机 server | 起（子进程） | **不起** |
| 界面来源 | `http://127.0.0.1:<port>` | `http://<master>:<port>` |
| 数据目录 `~/vico/{data,storage,logs}` | 使用 | 不使用（本机没有本地库） |
| daemon | 不需要（server 直接摸本机盘） | 需要（否则本机不能当执行环境） |
| 「局域网访问」设置 | 有意义 | 隐藏（本机没 server） |
| 「执行设备」设置 | 生成/吊销 token，看谁连我 | 改成「我连哪台 master」 |

代价明确：**slave 连不上 master 时整个界面不可用**，不做静默降级——降级会让「会话到底在哪个库」
变得不可推理。此时给「重试 / 改地址 / 退出」三条路。

## 配置

`~/vico/desktop.json`，权限 `0600`（含设备令牌明文）：

```json
{
  "mode": "slave",
  "browserAccess": { "enabled": false, "port": 3001 },
  "remote": {
    "serverUrl": "http://192.168.1.20:3001",
    "deviceToken": "<master 生成的一次性明文>",
    "execEnabled": true
  }
}
```

- 老配置没有 `mode` 字段 → 按 `master` 处理（那时只有这一种形态）。
- `execEnabled: false` = 只浏览 master 的界面，本机不起 daemon。
- 令牌留空保存 = 沿用已有令牌（连接页不回传明文，只显示「已保存」）。

## daemon 什么时候起

三个条件同时满足才 spawn：`mode === 'slave'` + `execEnabled` + 有设备令牌。master 模式下**永不**起
（server 已能直接读写本机盘，再套一层只是给自己加一跳网络）。

托管完全取代「复制一行 `npx vico-daemon ...` 去终端粘」：

- hub 地址由 `serverUrl` 推导：`http(s)` → `ws(s)` + `/api/v1/exec/channel`；
- 参数：`--workspace-root $HOME`，`--roots $HOME,$HOME/vico`（家目录 + 自己的配置/skills）；
- 令牌走**环境变量** `VICO_DAEMON_TOKEN`，不进 argv，避免同机 `ps` 看到明文；
- 进程退出按 1s→2s→4s…30s 退避重启，连续失败 3 次弹一次提示（不打断使用，界面还能用）；
- 退出应用时先 `SIGTERM`（daemon 会收掉在跑的子进程），3s 后 `SIGKILL`；
- 日志 `~/vico/logs/daemon.log`，菜单里可直接打开。

## 首次进入 slave

`mode=slave` 且没有 `serverUrl` 时，主进程打开一张**壳自带的表单页**（`src/renderer/index.html`，
不是 web 应用的一部分）：填 master 地址 + 设备令牌 + 是否作为执行环境 → 「测试连接」探 `/health`
→ 「保存并重启」。保存后统一 `app.relaunch()`，因为模式与负载地址都是启动期决定的。

切模式也在菜单里：「服务 → 切换到从机模式（Slave）…」/「切回主机模式（Master）…」，都会先确认再重启。

结果：slave 用户从头到尾没碰过命令行。

## 安全边界

- 连接页的 IPC（`vico:connect:*`、`vico:mode:set`）在主进程校验**调用来源**：只接受 `file://`
  或 electron-vite 的 dev server，远端 master 页面即便带 preload 也改不了本机配置；
- `vico:browser-access:set` 在 slave 模式下直接返回、不写配置——否则会把本机 server 意外拉起来；
- 桌面端渲染层能力仅限「运行时信息 + 壳操作」，业务请求仍是同源相对路径直连。

## 打包

`scripts/build-daemon.mjs` 用 esbuild 把 `packages/daemon` 打成 `runtime/vico-daemon.mjs`
（第三方依赖保持 external，与 server 共用 runtime 目录的 `node_modules`），由 `build-runtime.mjs`
在组装 runtime 时调用。开发态直接 `--import tsx packages/daemon/src/cli.ts`。

## 已知限制

- 终端（`node-pty`）仍在 master 上派生，不跟着执行环境走；远端会话时 `TerminalView` 顶部有明确提示。
- 跨机不搬文件：slave 的工作区是它自己的目录；会话 workspace 不做换算，切到远端后要选那台机器上真实存在的路径，选错直接报错。
- 终端只在 master 跑：workspace 指向本机不存在的目录时，终端会先给出明确提示再断开。
- 长命令依赖心跳：master 的通道有 30s 空闲判定（入站帧才算活跃），而一条命令可能跑一分钟——daemon 每 20s 发一次 `ping` 保活，不发的话长命令会在 30s 处被判离线、请求以 `ENV_OFFLINE` 失败。
- daemon 上报的 `online` 只代表 `connectWire()` 返回，连接中途断开由 daemon 自己退避重连，
  界面上的状态文字因此写「已启动」而不是「在线」。
