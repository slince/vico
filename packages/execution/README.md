# @vico/execution

按会话在「本机」与「远端执行环境」之间切换 bash / 文件系统能力。

存在的理由：`bash` 与 `filesystem` 工具是容器级单例，一次构建供所有 Agent、所有会话使用；而「这一轮到底在哪台机器上跑」是每轮对话才确定的。两者无法在构建期对齐，所以把选择推迟到**调用时**——工具拿到的永远是这一个门面对象，门面再按当前会话上下文解析真实实现。

```text
bash 工具 ─┐
           ├─→ ExecutionRouter.bash / .fs ──→ resolve(envId) ──→ 本机执行器 / RemoteCommandExecutor
fs 工具 ───┘                                     ↑
                                         AsyncLocalStorage 里的 envId
```

## 用法

```ts
import { ExecutionRouter } from '@vico/execution';

// boot 阶段：本机侧绑定（本地或 SSH，由 bash 的 backend 配置决定）
const router = new ExecutionRouter({ local: { bash: localCommandExecutor, fs: localFilesystem } });

// server 阶段：把在线通道接进来（不注入时任何远端 envId 都按离线处理）
router.setSource(new HubExecutionSource({ hub, localWorkspaceRoot }));
```

工具执行边界注入上下文：

```ts
import { withExecutionEnv } from '@vico/utils';

await withExecutionEnv(thread.metadata?.executionEnvId, () => tool.execute(call, ctx));
```

## 关键取舍

| 问题 | 做法 | 原因 |
| --- | --- | --- |
| 什么时候解析目标 | **每次调用**都重新 `resolve()`，不缓存绑定 | 机器中途掉线时下一条命令立刻失败，而不是往一条死通道里写 |
| 远端不可用怎么办 | 抛 `ExecutionEnvUnavailableError`（`code` = `ENV_OFFLINE`） | 绝不静默退回本机执行——用户会以为命令跑在远端 |
| 上下文怎么传 | `@vico/utils` 的 `AsyncLocalStorage` | 工具是单例，只能靠隐式上下文；放叶子包避免框架层反向依赖 bash / fs |
| 为什么能后注入 source | DI 容器 `register` 对重复 token 直接抛错，没有覆盖机制 | token 必须是一个可变持有者（路由器实例），而非纯函数 |

## 模块

- `ExecutionRouter`：`bash` / `fs` 两个门面 + `setSource()` 后注入远端来源。
- `ExecutionBinding`：一个环境下要用的 `{ bash, fs }`。
- `RemoteExecutionSource`：由持有连接的一方实现（server 的 `ExecHub`），`resolve(envId)` 找不到返回 `undefined`。
- `ExecutionEnvUnavailableError`：错误码 `ENV_OFFLINE`，上层据此提示用户启动 daemon。
