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

- `protocol.ts`：`PROTOCOL_VERSION` / `MIN_PROTOCOL_VERSION`、`Frame` 联合类型、`WIRE_METHODS` 方法表、各方法入参/出参、`WireErrorCode`。
- `version-negotiation.ts`：`negotiateVersion()`。双端各报一个区间 `[minVersion, version]`，握手取交集；无交集下发 `PROTOCOL_VERSION` 错误并断开。`hello-ok` 回的是协商后的版本（可能低于本端最高版本）。
- `codec.ts`：`encodeFrame` / `decodeFrame`、base64 编解码。解码失败不抛异常，返回错误由通道下发关闭帧。
- `channel.ts`：`WireChannel`，维护 `id → pending` 表、`maxInflight` 排队、`nextControl(predicate)` 控制帧等待，关闭时把在途请求统一以 `ENV_OFFLINE` 拒绝。
- `transport.ts` / `ws-transport.ts`：`WireTransport` 四方法抽象与 WebSocket 实现。
- `server.ts`：`WireServer`，`verify` 注入鉴权，`register` / `get` / `list` / `accept` / `closeAll`，空闲超时缺省 30s。版本协商先于 `verify`：版本对不上时连鉴权都省了。

## 版本升级约定

- 加新帧 / 改帧结构：`PROTOCOL_VERSION` +1，`MIN_PROTOCOL_VERSION` 不动（新帧只在新版本里用）。
- 真的不再兼容旧报文：才抬高 `MIN_PROTOCOL_VERSION`，等于旧版对方直接连不上。
- 可选能力走 `EnvInfo.capabilities`（`ENV_CAPABILITY`），不靠版本号表达：同一版协议下不同 daemon 可以只实现一部分能力，上层据此决定是否露出入口。
