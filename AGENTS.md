# AGENTS.md

给在本仓库里工作的 AI Agent / 协作者的入口说明。项目全貌看 `CLAUDE.md`，模块与数据流看 `docs/architecture.md`。

## 开工前先读对应文档

| 你要动的东西 | 先读 |
|---|---|
| 任何代码 | `CLAUDE.md`（技术栈 / 目录 / 规范） |
| 核心模块（agent、thread、memory、stream、boot、tool、skill） | `docs/architecture.md` |
| 某块能力的历史决策与踩坑 | `docs/insights/` 下对应文档（按「模块-功能」命名） |
| `vico/server/src/**` | `docs/ts-server-best-practices.md` |
| `vico/web/src/**` | `docs/react-best-practices.md` |
| 写 Skill | `vico/skills/*/SKILL.md` 的实际写法 + `packages/skill/src/fs-skill-loader.ts` |

## 硬性约定

- **依赖版本一律走 catalog**：第三方版本写在根 `pnpm-workspace.yaml` 的 `catalog:`，子包用 `"catalog:"` 引用，不在子包写死版本。
- **依赖分层单向**：`types` → `utils/di/fs/events` → 领域包（thread/memory/rag/model/skill/tool/…）→ `agent` → `boot` → `vico/server`。禁止反向 value import，禁止出现运行时循环。
- **装配只在 boot**：`@vico/agent` 只做编排，不自行组装工具/技能；`buildTools` / `buildSkills` 在 `packages/boot/src/lib/`。新增框架能力 = 建包 + 在 `packages/boot/src/providers/` 声明配置段与 token。
- **框架 vs 应用**：HTTP 服务、认证、数据库连接、文件上传属于应用层（`vico/server`），不进 `packages/`。
- **服务端分层**：路由 handler 第一行 `getAuthContext(c)`，只做鉴权与参数校验；业务规则下沉 `src/services/`；实例一律从 `getContainer()` 取，不 new。
- **ESM**：相对导入带 `.js` 后缀。
- **注释**：导出函数/组件/类型写 JSDoc；关键逻辑行写行注释说明意图。
- **前端**：每个数据驱动组件覆盖 加载 / 空 / 错误 / 正常 四态。
- **文档沉淀**：完成关键功能后在 `docs/insights/{模块}-{功能简述}.md` 记一笔；改核心模块前先查 `docs/architecture.md`。
- **搬迁/改名后跑 `pnpm docs:check`**：它会校验 `AGENTS.md`、`CLAUDE.md`、`docs/` 现行文档里引用的路径，失效即报错。

## 常用命令

```bash
pnpm dev            # server:3001 + web:5173
pnpm build          # turbo 构建全部包
pnpm dev:server     # 只起服务端
pnpm dev:web        # 只起前端
pnpm db:migrate     # drizzle 迁移
pnpm app:build <id> # 构建某个轻应用前端
pnpm docs:check     # 校验文档里引用的仓库路径是否还存在
```

默认登录：`admin` / `admin123`（`vico/server/src/auth/seed.ts` 首次启动创建）。

## 注意

- **本项目已不使用 Mastra**。`packages/` 是自研框架（`@vico/agent` 等）。历史文档里出现的 Mastra、`server/src/mastra.ts`、`packages/server` 路径均已作废，不要照抄。
- `docs/feature/` 与部分 `docs/insights/` 是历史设计稿，可能停留在旧实现；与代码冲突时**以代码为准**，并顺手修正文档。
