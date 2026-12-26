# @vico/bash-remote

通过 wire 通道在另一台机器执行命令的 `CommandExecutor` 适配器。

消费 `@vico/bash` 的 `Command` / `CommandResult` / `CommandExecutor` 抽象与 `@vico/wire` 的通道，把一次 `execute()` 变成一次 `bash.exec` 调用。对上层完全透明：`bash-tool` 不知道自己面对的是本机磁盘还是 NAT 后面的一台桌面机。

## 快速使用

```ts
import { parseCommand } from '@vico/bash';
import { RemoteCommandExecutor } from '@vico/bash-remote';

const executor = new RemoteCommandExecutor({ channel }); // channel 来自 @vico/wire

const result = await executor.execute(parseCommand('pnpm test', { cwd: '/www/app' }));
if (result.truncated) console.warn('输出被截断，只看到头尾');
```

## 取舍

- **非流式**：一次调用等到命令结束才返回。第一版明确不做流式，实时输出仍走 PTY over WebSocket 那条链路。
- **截断而非无限传**：单条命令输出超过 `maxOutputBytes`（缺省 1MB）时，保留头尾各 1/4、中间插省略标记，并置 `truncated`。理由是编译错误与测试结论都在最后几行——砍掉尾巴等于砍掉最有用的信息。
- **错误只映射执行侧明确表达的语义**：`TIMEOUT` → `timedOut`、`BLOCKED` → `blocked`、`CANCELLED` → 空结果。网络断连等一律抛出，不伪装成「命令失败」，否则模型会去重试一条根本没跑过的命令。
- **RPC 超时留宽限**：调用侧超时取 `command.timeout + 5s`，避免对端还在跑、这边已经判死。
- **可中断**：`execute(command, { signal })`，abort 时按 `onRequestId` 拿到的请求 id 向执行侧发 `bash.cancel`，等它返回带 `cancelled: true` 的真实结果（含已产出的部分输出）。已经 abort 的信号不会再派发命令。

## 模块

- `RemoteCommandExecutor`：`CommandExecutor` 实现，构造参数 `{ channel, maxOutputBytes? }`。
- `truncateOutput(text, maxBytes)`：按 UTF-8 字节切头尾，并清掉被切开的半个字符留下的替换符，返回 `{ text, truncated, omittedBytes }`。
