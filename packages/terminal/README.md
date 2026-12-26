# @vico/terminal

终端会话管理层：维护 pty 进程与 headless 屏幕（@xterm/headless）的保活生命周期。

`TerminalSessionManager` 只认不透明的 `sessionKey`(由调用方拼接，不感知 thread / terminal 领域概念），
通过 `createSession / getSession / destroySession / destroyAll` 管理会话生命周期；
`session` 句柄驱动 `attach / input / resize / detach / destroy`。`cwd` 与 `logger` 由调用方注入。

**本包不含任何传输格式**：follower 是结构化回调，帧怎么编码（JSON / 二进制 / wire 流）完全由调用方决定。
同一份代码既能被本机 WebSocket 路由用，也能被远端 daemon 用（后者把帧写成 wire 字节流）。

## 快速使用

```ts
import { TerminalSessionManager } from '@vico/terminal';

const manager = new TerminalSessionManager(logger);

// sessionKey 的语义完全由调用方定义（如 `${threadId}:${terminalId}`）
const session = manager.createSession('thread-1:terminal-a');

// 连接建立：返回快照（新建或复用都会给），调用方先回放快照再收增量
const attached = session.attach(
  {
    onOutput: (data) => push(data),                 // 返回 Promise 会被 await（背压）
    onExit: (code, message) => showExit(code, message),
  },
  { cwd: '/path/to/workspace', cols: 120, rows: 32 },
);
if (!attached) throw new Error('shell 派生失败');
render(attached.snapshot);

// 消息：控制帧自己解析，输入直接灌进来
session.input('ls\n');
session.input(bytes);            // 二进制输入（按 UTF-8 解码）
session.resize(120, 40);

// 连接关闭：只摘连接，pty 保留（无连接 30 分钟后回收）
session.detach(follower);
```

## 行为约定

- **保活**：`attach` 命中既有进程时返回 `created: false` 并回放当前屏幕；全部连接断开后启动空闲回收（30 分钟），超时 kill。
- **快照**：`snapshot` 是当前屏幕的序列化文本，调用方应让终端 `reset()` 后整段写入。
- **顺序与背压**：pty 输出串成一条投递链，前一块没投完不会发下一块；积压超过 64 块时暂停读取 pty，背压沿「内核管道 → 子进程」传导。
- **退出原因**：`onExit(code, message?)` 的 `message` 给用户看（如「终端会话已关闭」），正常退出时省略。
- **尺寸**：`attach` 可用 `cols/rows` 指定初始尺寸，之后靠 `resize` 校准；headless 屏幕保留 1000 行回滚。
