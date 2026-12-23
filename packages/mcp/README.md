# @vico/mcp

MCP（Model Context Protocol）客户端接入：连接池 + 工具适配 + ToolLoader。

一次接入三件事：

| 模块 | 职责 |
|---|---|
| `McpClientManager` | 连接池：按配置建连（stdio / streamable-http）、抓 `tools/list` 快照、维护每个 server 的状态 |
| `adaptMcpTool` / `adaptMcpTools` | 把 MCP 工具转成 `@vico/tool` 的 `Tool`，名字统一为 `mcp__<server>__<tool>` |
| `createMcpToolLoader` | 包装成 `ToolLoader`，交给 `@vico/tool` 注册表按 turn 解析 |

## 快速使用

```ts
import { McpClientManager, createMcpToolLoader } from '@vico/mcp';

const manager = new McpClientManager({
  servers: [
    { name: 'fs', transport: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'] } },
    { name: 'remote', transport: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer ...' } } },
  ],
  logger,
});

const loader = createMcpToolLoader(manager);   // 交给 ToolRegistry 的 loader 槽位
await manager.ready();                          // 握手 + 首轮 tools/list
manager.status();                               // 每个 server 的 state / toolCount / error
await manager.refresh('remote');                // 单个 server 重连 + 刷新工具
await manager.close();
```

## 设计要点

- **连接与工具列表都在 manager 里做，loader 只读内存快照**。`ToolRegistry` 在每个 turn 起始调用
  `resolve()`，loader 里若做建连 / 探活 / `tools/list` 会直接拖慢 turn 启动。
- **单个 server 失败不影响其他 server，也不影响启动**：状态记为 `error`，它的工具缺席，UI 可据此标红。
- **`dynamic` 默认 false**：一个 turn 内工具集必须稳定，否则 prompt cache 失效、审批判定与执行查找会错位。
  server 变更后走 `manager.refresh()` + 注册表重建。
- **工具名带来源前缀**（`mcp__server__tool`），描述里也标注来源，让模型知道这是第三方 server 的定义。

## 探活

`probeMcpServer(config, { timeoutMs, logger })` 单独建一次连接、拿完工具列表就断开，
用于「保存配置前先测一下」这类场景，返回 `{ ok, tools, error?, durationMs }`（`tools` 只含 name/description，
供界面展示）。

## 配置形态

`@vico/boot` 的 `mcp` 段（`mcpSchema`）：

```yaml
mcp:
  enabled: true                 # 总开关，关掉则整个装配短路（不建连、不产出工具）
  connect_timeout_ms: 15000     # 单次连接（握手 + 首次 tools/list）超时
  servers:
    - name: fs
      enabled: true
      transport:
        type: stdio
        command: npx
        args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp']
    - name: remote
      transport:
        type: http
        url: https://mcp.example.com/mcp
        headers: {Authorization: 'Bearer ...'}
```
