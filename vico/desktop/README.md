# Vico 桌面端（Electron 壳）

把 web + server 装成一个双击就能用的应用，并额外负责两件只有桌面才做的事：
起停 server 子进程、以及在「从机模式」下托管 `vico-daemon`。

## 两种运行模式

一台桌面**只能是 master 或 slave**（`~/vico/desktop.json` 的 `mode`）：

- **master**：本机起 server，数据、会话、模型、agent 全在本机。默认形态。
- **slave**：本机**不**起 server，窗口加载**远端 master** 的地址；本机只跑 `vico-daemon`，
  把命令执行与文件读写提供给它（master 的会话可以把执行环境切到这台机器）。

切换入口在菜单「服务」下，切换会重启应用。slave 首次启动会弹一张表单页，填 master 地址 +
设备令牌（在 master 的「通用设置 → 执行设备」生成）。

详细取舍与实现见 [`docs/insights/remote-execution-desktop-modes.md`](../../docs/insights/remote-execution-desktop-modes.md)。

## 目录结构

```
src/main       主进程：settings / paths / supervisor(server) / daemon / menu
src/preload    contextBridge，只暴露「运行时信息 + 壳操作」
src/renderer   只有一张「连接 master」表单页（slave 首次启动、改地址用）
src/shared     preload 与渲染层共用的类型
scripts        prepare-dev.mjs / build-runtime.mjs / build-daemon.mjs / after-pack.cjs
```

## 数据位置

配置、日志、数据库、skills 全在 `~/vico`：

```
~/vico/desktop.json            壳偏好（mode / browserAccess / remote，权限 0600）
~/vico/server.config.yaml      server 配置
~/vico/data  storage  logs     数据库 / 附件 / 日志（server.log、daemon.log）
```

## 命令

```bash
pnpm --filter @vico/desktop dev        # 开发态（需要先 build web）
pnpm --filter @vico/desktop build      # 组装 runtime + 构建 main/preload/renderer
pnpm --filter @vico/desktop dist:mac   # 出 dmg / zip
```

`build` 会调用 `scripts/build-runtime.mjs`：打包 server（esbuild）、打包 daemon（esbuild）、
把 web dist 与 drizzle 迁移拷进 `runtime/`，并在那里装一份 hoisted 的生产依赖。
