# @vico/wire

远程执行环境的线协议：帧编解码、双向对称 RPC 通道、hub 端连接注册表。

这个包只负责「两端怎么说话」，不含任何业务语义——哪些命令能跑、哪个路径能读，全都由使用方注入。它被 `@vico/bash-remote`、`@vico/fs-remote`、`@vico/daemon` 共同消费。

## 关键设计

- **双向对称**：握手之后两端完全对等，都能发 `req`。master 让 daemon 执行命令，用的就是这条由 daemon 主动建起来的连接（反向 RPC，同 `ssh -R` / frp），因此 NAT 后面的机器不需要可被直连的地址。
- **连接即身份**：daemon 在 `hello` 帧里自报 `envId`，hub 据此登记；没有「注册地址」这一步，也就不存在地址过期问题。
- **错误码有语义**：`OUTSIDE_WORKSPACE` / `NOT_FOUND` / `TIMEOUT` / `ENV_OFFLINE` 等 12 个码，都是上层能给出有意义提示的粒度，不用笼统的 `INTERNAL` 糊过去。

## 快速使用

```ts
// daemon 侧：出站连 hub
import { connectWire } from '@vico/wire/client';

const channel = await connectWire({
  url: 'wss://master.local/api/v1/exec/channel',
  role: 'daemon',
  token: deviceToken,
  env: { envId: 'host:mac', name: 'MacBook Pro', /* ... */ },
  handlers: { 'bash.exec': async (params) => runCommand(params) },
});
```

```ts
// hub 侧：接连接、登记环境，再在已有连接上发起调用
import { WireServer } from '@vico/wire/server';

const hub = new WireServer({
  verify: (hello) => (isValidDeviceToken(hello.token) ? { ok: true, env: hello.env } : {
    ok: false,
    error: { code: 'UNAUTHORIZED', message: 'invalid token' },
  }),
});

const channel = hub.get('host:mac');
const result = await channel?.call('bash.exec', { cmd: 'ls' });
```

## 入口

| 入口 | 内容 | 谁用 |
| --- | --- | --- |
| `@vico/wire` | 协议常量、帧编解码、`WireChannel`、`WireRpcError`、`createMemoryPair` | 全部 |
| `@vico/wire/client` | `connectWire()`：建连 + 握手 | daemon |
| `@vico/wire/server` | `WireServer`：握手校验、环境注册表、按 `envId` 取通道 | hub |
| `@vico/wire/memory` | `createMemoryPair()`：无端口的双端通道，供测试用 | 测试 |

## 模块

- `protocol.ts`：`PROTOCOL_VERSION`、`Frame` 联合类型、`WIRE_METHODS` 方法表、各方法入参/出参、`WireErrorCode`。
- `version-check.ts`：`checkVersion()`。双方版本必须完全相等，否则下发 `PROTOCOL_VERSION` 错误并断开（校验排在鉴权之前）。
- `codec.ts`：`encodeFrame` / `decodeFrame`（只管文本车道）；载荷帧的 `len` 严格校验。解码失败不抛异常，返回错误由通道下发关闭帧。
- `channel.ts`：`WireChannel`，维护 `id → pending` 表、`maxInflight` 排队、`nextControl(predicate)` 控制帧等待，关闭时把在途请求统一以 `ENV_OFFLINE` 拒绝。
- `transport.ts` / `ws-transport.ts`：`WireTransport` 四方法抽象与 WebSocket 实现；`send` 收 `string | Uint8Array`，分别落到文本/二进制帧。
- `server.ts`：`WireServer`，`verify` 注入鉴权，`register` / `get` / `list` / `accept` / `closeAll`，空闲超时缺省 30s。版本协商先于 `verify`：版本对不上时连鉴权都省了。

## 载荷传输

长命令（`npm run build` 跑一分钟那种）不能等跑完才回一帧；`cat` 出来的二进制文件也不该
base64 撑大三分之一。所以协议把「一帧消息」拆成两条车道：

- **文本车道 = 协议**：JSON 帧，收发帧、路由、心跳都走这里；
- **二进制车道 = 载荷**：只有大块内容，随 `blob-chunk` 的长度声明紧随其后到达。

四个相关帧：

| 帧 | 方向 | 作用 |
| --- | --- | --- |
| `req` + `blob: true` | 调用方 → 被调方 | 声明「我愿意收载荷」 |
| `blob-open {id, bytes?}` | 被调方 → 调用方 | 载荷流开始，`bytes` 是总长度提示（可选） |
| `blob-chunk {id, len}` + 一条二进制消息 | 被调方 → 调用方 | 一块内容，本体走二进制车道 |
| `blob-chunk {id, text}` | 被调方 → 调用方 | 一块内容，文本内联（不必包成二进制） |
| `blob-end {id}` | 被调方 → 调用方 | 载荷流结束，随后是正常的 `res` |
| `blob-ack {id, bytes}` | 调用方 → 被调方 | 累计已消费字节，用于流控 |

用法：

```ts
// 被调方：handler 拿到的 context 带 writeBlob
channel.register('bash.exec', async (params, ctx) => {
  ctx.writeBlob.open();
  for await (const chunk of childOutput) await ctx.writeBlob.write(chunk); // 窗口满会挂起
  ctx.writeBlob.end();
  return { exitCode: 0, truncated: false };   // 元数据仍在 res 里
});

// 调用方
const result = await channel.callBlob('bash.exec', { cmd }, {
  onChunk: (chunk) => appendToUi(chunk),       // string 或 Uint8Array
});
```

约定与取舍：

- **最终结果仍走一次 `res`**：载荷只是过程内容，汇总（退出码、耗时、`truncated`）在 `res` 里。
- **二进制不过 base64**：`Uint8Array` 走 ws 二进制帧，`len` 声明长度、本体紧跟着发。两条消息的先后由传输保证，所以载荷里不需要再带 id 头。
- **多流并发**：一条连接上可以同时有多条载荷流（不同 `req id`），长度声明与本体成对出现，交错也不会串台。
- **边界错误一律断连**：二进制消息前面没有 `blob-chunk {len}`，或实际长度与声明不符，都会 `close(1002)`——这两条是判断消息边界的唯一依据，放过去会让整条连接错位。
- **一次调用一条载荷流**：`open` / `write` / `end` 的顺序固定；`handler` 忘了 `end` 时通道在 `res` 之前补发一条。用法错误（没 `open` 就 `write`、调用方没声明 `blob`）同步抛，不会变成没人 await 的 rejected promise。
- **超时是「无进展」**：每收到一块重置计时（缺省 30s），长命令没有总时长上限；硬上限由方法自己负责（如 `bash.exec` 的 `timeoutMs`）。
- **流控是字节窗口**（`blobWindowBytes`，缺省 1 MiB）：未确认字节到窗口，`write` 挂起等 `blob-ack`，背压自然传导到生产侧（暂停读子进程 → 管道满 → 子进程阻塞）。`blob-ack` 带**累计**消费字节，丢一帧不会让计数漂移。单块自身就大于窗口时放行（`inFlight === 0`），否则永远发不出去。
- **消费慢就会压住生产**：`onChunk` 返回 Promise 会被 await 后再 ack，所以「渲染慢」会自然变成「生产慢」，不需要另设限流参数。
- **迟到块直接丢**：调用超时/结束后再到的载荷帧不会报错，与迟到 `res` 同一处理方式。

## 版本约定

- 加新帧 / 改帧结构：`PROTOCOL_VERSION` +1。没有区间协商，master 与 daemon 一起升级——这是新产品，不存在需要长期共存的旧端。
- 版本不一致即拒绝连接，不会出现「连上了但每条请求都失败」。
- 可选能力走 `EnvInfo.capabilities`（`ENV_CAPABILITY`），不靠版本号表达：同一版协议下不同 daemon 可以只实现一部分能力，上层据此决定是否露出入口。
