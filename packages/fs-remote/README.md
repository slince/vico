# @vico/fs-remote

通过 wire 通道读写另一台机器文件系统的 `Filesystem` 适配器。

实现 `@vico/fs` 的 `Filesystem` 端口（8 个方法），把每次调用映射成一次 wire 请求。`fs-tool` 与 `workspace` 工具因此不用关心文件到底在哪台机器上。

## 快速使用

```ts
import { RemoteFilesystem } from '@vico/fs-remote';

const filesystem = new RemoteFilesystem({ channel }); // channel 来自 @vico/wire

const text = await filesystem.readTextFile('/Users/me/app/package.json');
await filesystem.writeFile('/Users/me/app/out.json', JSON.stringify(data));
```

## 取舍

- **路径原样传递**：路径是执行侧的绝对路径，不做跨机器映射。越界由执行侧白名单拒绝（`OUTSIDE_WORKSPACE`），不在这里猜测或重写用户路径。
- **二进制走 base64**，单文件上限缺省 8MB。超限直接报 `EFBIG`，**不截断**——静默截断会写坏文件、读出错数据，比失败更难排查。大文件应当走对象存储中转。
- **错误码对齐本地语义**：`NOT_FOUND` 映射成带 `ENOENT` 的 Error，`PERMISSION_DENIED` 映射成 `EACCES`，让既有调用方的 `try/catch` 不必区分本地与远程。

## 模块

- `RemoteFilesystem`：`Filesystem` 实现，构造参数 `{ channel, maxFileBytes? }`；覆盖 `readFile` / `readTextFile` / `writeFile` / `readDir` / `mkdir` / `exists` / `stat` / `unlink`。
