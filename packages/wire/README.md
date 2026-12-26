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

## 字节流

长命令不能等跑完才回一帧；`cat` 出来的二进制也不该 base64 撑大三分之一；终端这种
长会话还要**双向**同时跑字节。所以协议有两层：

- **调用**：`req` / `res` 一问一答，带结构化参数与结果；
- **流**：`stream-*` 帧组成**一条单向字节流**，与调用完全解耦。

一条流四个帧：

| 帧 | 方向 | 作用 |
| --- | --- | --- |
| `stream-open {id, bytes?}` | 发起方 → 对端 | 开流，`bytes` 是总长度提示（可选） |
| `stream-chunk {id, len}` + 一条二进制消息 | 发起方 → 对端 | 一块字节，本体走二进制车道 |
| `stream-chunk {id, text}` | 发起方 → 对端 | 一块文本，内联即可 |
| `stream-end {id}` | 发起方 → 对端 | 流结束 |
| `stream-ack {id, bytes}` | 接收方 → 发起方 | 累计已消费字节，用于流控 |

要点：**流名 `id` 由发起方决定，与 `req` / `res` 无关**。两端都能开流，一条连接上
可以同时有多条，方向互不相干——终端就是「客户端开一条输入流 + 服务端开一条输出流」。

两种用法：

```ts
// 1) 长命令：用调用 id 当流名，处理器 ctx.openStream() 缺省就是它
channel.register('bash.exec', async (params, ctx) => {
  const out = ctx.openStream();
  for await (const chunk of childOutput) await out.write(chunk); // 窗口满会挂起
  out.end();
  return { exitCode: 0, truncated: false };                      // 元数据仍在 res 里
});

const result = await channel.call('bash.exec', { cmd }, {
  onStream: (chunk) => appendToUi(chunk),                        // string 或 Uint8Array
});

// 2) 长会话（终端）：两边各自开流、各自监听，不经过 req/res
channel.onStream((event) => {
  if (event.type === 'chunk' && event.id === 'pty:out') term.write(event.chunk);
});
const input = channel.openStream({ id: 'pty:in' });
await input.write(new Uint8Array([3]));   // Ctrl-C
```

约定与取舍：

- **二进制不过 base64**：`Uint8Array` 走 ws 二进制帧，`len` 声明长度、本体紧跟着发。两条消息的先后由传输保证，所以内容里不需要再带 id 头。
- **监听可注销**：`onStream` / `onClose` 都返回注销函数——同一条通道上会挂多个消费者（每个终端一个），只加不减会漏。
- **多流并发**：不同 `id` 的流可以随便交错，长度声明与本体成对出现，不会串台。
- **边界错误一律断连**：二进制消息前面没有 `stream-chunk {len}`、实际长度与声明不符、没 `open` 过的流收到块，都 `close(1002)`——这几条是判断消息边界的唯一依据，放过去会让整条连接错位。
- **流控是字节窗口，且按流各自算**（`streamWindowBytes`，缺省 1 MiB）：未确认字节到窗口，`write` 挂起等 `stream-ack`，背压自然传导到生产侧（暂停读子进程 → 管道满 → 子进程阻塞）。因为窗口是按流的，一条大输出不会把另一条流（例如终端输入）堵住。`stream-ack` 带**累计**字节，丢一帧不会让计数漂移；单块自身大于窗口时放行（`inFlight === 0`），否则永远发不出去。
- **消费慢就会压住生产**：`onStream` / `onChunk` 返回 Promise 会被 await 后再 ack，所以「渲染慢」会自然变成「生产慢」，不需要另设限流参数。
- **流不占调用槽**：`maxInflight` 只管 `req`，长会话开着不会挤掉普通调用。
- **不设流级超时**：流自己不带 timer。要超时的是「这次调用」（`call` 的 `timeoutMs`，给了 `onStream` 时按「无进展」重置）；终端这类长会话的超时与回收由上层（pty 会话管理）负责。
- **用法错误同步抛**：已 `end` 的流再 `write`、同名流重复 `open` 都同步 throw，不走「返回 rejected promise」那条路，避免 handler 忘 `await` 时静默丢错。

## 版本约定

- 加新帧 / 改帧结构：`PROTOCOL_VERSION` +1。没有区间协商，master 与 daemon 一起升级——这是新产品，不存在需要长期共存的旧端。
- 版本不一致即拒绝连接，不会出现「连上了但每条请求都失败」。
- 可选能力走 `EnvInfo.capabilities`（`ENV_CAPABILITY`），不靠版本号表达：同一版协议下不同 daemon 可以只实现一部分能力，上层据此决定是否露出入口。
