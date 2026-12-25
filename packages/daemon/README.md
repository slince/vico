# @vico/daemon

执行环境守护进程：跑在用户本人的机器上，主动出站连 master，把本机的命令执行与文件读写能力开放给 master 的 loop。

它是「按会话切换执行环境」在 NAT 场景下能成立的前提——桌面机没有公网地址、也不该开端口，所以连接永远由 daemon 发起，master 在这条已有连接上做反向调用。

## 快速使用

```bash
npx vico-daemon \
  --hub-url wss://master.local/api/v1/exec/channel \
  --token <device-token> \
  --workspace-root /Users/me/vico
```

同样的配置也可以走环境变量：`VICO_DAEMON_HUB_URL` / `VICO_DAEMON_TOKEN` / `VICO_DAEMON_WORKSPACE` / `VICO_DAEMON_ROOTS` / `VICO_DAEMON_NAME`。参数优先级高于环境变量。

刻意不读配置文件：配置项很少，而 token 不该落到磁盘上，交给 supervisor（launchd / systemd）注入更安全。

## 安全边界

| 防线 | 实现 |
| --- | --- |
| 只放行白名单根内的路径 | `PathWhitelist`，用 `path.relative` 判定，避免 `/home/user-evil` 被判进 `/home/user` |
| 命令的 `cwd` 也要过白名单 | `bash.exec` 处理器先 `resolve` 再执行 |
| 默认拒绝调用方注入环境变量 | `allowEnv` 缺省 `false`——否则等于把 `LD_PRELOAD`、`PATH` 一并交出去 |
| 鉴权失败不重连 | `UNAUTHORIZED` 直接抛出终止，不进入退避循环刷日志 |

## 重连

断线默认按指数退避重连（1s 起、翻倍、30s 封顶）。`retryInitial` 控制首次建连失败是否也重试——hub 可能比 daemon 起得晚，常驻进程不该因为一次连不上就退出。

## 模块

- `VicoDaemon`：生命周期管理（`start()` / `stop()`）、握手时上报 `EnvInfo`（`envId` 缺省 `host:<主机名>`）、断线重连。
- `createExecHandlers({ whitelist, workspaceRoot, defaultTimeoutMs, allowEnv, fs })`：`method → handler` 映射，可直接交给 `connectWire`；也可单独注册到任意 `WireChannel` 上测试。
- `PathWhitelist`：多根白名单校验，越界抛 `OUTSIDE_WORKSPACE`。
- `cli.ts`：`vico-daemon` 命令入口，处理 `SIGINT` / `SIGTERM` 优雅退出。

## 已知限制

- `bash.cancel` 尚未实现：第一版只支持超时终止，命令跑起来后无法中途打断。要做到「点了停止就真停」，daemon 侧需要自己持有 `spawn` 句柄，而不是复用 `LocalCommandExecutor`。
- 输出不流式：一次性返回，超大输出由调用侧截断。
