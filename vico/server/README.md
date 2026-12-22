# @vico/server

Vico 应用后端：Hono API 服务 + 对话执行 + 各类应用能力。

提供 REST / SSE / WebSocket 接口：对话（ag-ui 流协议，断线不打断执行）、线程与轮次、Agent 管理、`SKILL.md` 技能、知识库与 RAG、命令审批、轻应用托管、Agent Home 卡片、定时任务、语音、终端；认证由 better-auth（Session Cookie）承担。框架能力（Agent 循环、工具、记忆、流协议）在 `packages/` 的 `@vico/*` 包中。

## 启动

```bash
pnpm dev                              # 同时启动 server(3001) 与 web(5173)
pnpm --filter @vico/server dev        # 仅启动后端（tsx watch，默认 :3001）
pnpm --filter @vico/server db:migrate # 执行数据库迁移
```

- 配置：`server.config.yaml`（支持 `${ENV_VAR}` 插值）
- 默认登录账号：`admin` / `admin123`

## 相关文档

- [架构说明](../../docs/architecture.md)
