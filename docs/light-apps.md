# 轻应用（Light App）机制

一个轻应用就是一个独立目录，里面同时放**前端工程**、**后端 Hono 子 app** 和一份 **`app.json` 清单**。
服务端只负责「扫描 → 安装 → 托管前端静态产物 → 把 `/api/apps/<id>/*` 转给后端」，不参与运行时的 JS 打包。

## 目录与清单

扫描根目录由 `server.config.yaml` 的 `apps.scan_paths` 决定，路径相对 `vico/server` 包根目录：

```yaml
apps:
  scan_paths:
    - "../../apps"        # 仓库内置应用（仓库根 apps/）
    - "~/vico/apps"       # 用户自建应用
  data_dir: "~/vico/app-data"   # 每个应用一个私有数据目录
  auto_build: true              # 安装时前端产物缺失就自动构建一次
  build_timeout_ms: 180000
```

同名应用以靠前的扫描路径为准；仓库内置应用不会被用户目录里的同名目录覆盖（用户目录在后）。

```
apps/snake-demo/
├── app.json                # 清单：id / 名称 / 图标 / 后端入口 / 前端产物位置
├── package.json            # 前端工程（build 脚本）
├── vite.config.ts          # base: './'，产物 dist/
├── index.html / src/
├── dist/                   # 构建产物（托管给 iframe）
└── server/index.js         # 后端入口：export function setup(app, ctx)
```

清单字段（`vico/server/src/apps/manifest.ts` 里的 `appManifestSchema`）：

| 字段 | 说明 |
| --- | --- |
| `id` | 必填，必须与目录名一致，`^[a-z0-9][a-z0-9._-]*$` |
| `name` / `description` / `icon` / `version` | 展示信息 |
| `server.entry` | 后端入口，缺省按 `server/index.ts` → `.mjs` → `.js` 探测 |
| `frontend.dist` / `frontend.entry` | 前端产物目录与入口文件，缺省 `dist/index.html` |
| `dev.url` | 开发态前端地址；未构建时前端会回退到这个 vite dev server |
| `permissions` | 预留 |

`id` 与目录名不一致时清单被判为非法（避免同名冲突与路由错位）。

## 三段职责

| 阶段 | 位置 | 说明 |
| --- | --- | --- |
| 扫描 | `apps/manifest.ts` | `parseAppManifest` / `resolveServerEntry` / `resolveFrontendEntry` / `isAppDir`，是清单与路径的唯一事实来源 |
| 构建 | `apps/builder.ts` | `buildApp()` 在应用目录执行 `package.json` 的 `build` 脚本（无则回退 `<runner> exec vite build`），包管理器按锁文件探测（pnpm / yarn / npm） |
| 校验 | `apps/builder.ts` | `verifyApp()` 检查清单、前端产物、后端入口能否 `import()` 出 `setup` |
| 托管 | `apps/app-manager.ts` | 静态托管 `dist/` + 后端子 app 挂载 + 安装状态落库 `light_apps` |
| 触发 | `apps/build.ts`（CLI）、`api/apps.ts`（HTTP） | 两者共用 `builder.ts`，行为一致 |

## 构建

```bash
pnpm --filter @vico/server app:build             # 全部应用
pnpm --filter @vico/server app:build snake-demo  # 单个应用
```

或走接口（管理员）：

```http
POST /api/v1/apps/:id/build
→ { ok, command, durationMs, output, frontendBuilt, entry }
```

- 构建失败不抛异常，`ok=false` 且 `output` 里是合并后的 stdout/stderr 尾部（最多 8000 字符）。
- 应用中心里，有前端工程（`build` 脚本或 `vite.config.*`）的应用在管理员视角下会多一个锤子按钮，
  点击即调用该接口，构建完成弹出输出弹窗（命令 / 耗时 / 完整输出尾部）。
- 安装（`POST /api/v1/apps/:id/install`）时若 `auto_build: true` 且前端入口不存在，会自动构建一次；失败只记 warning，并把输出透到 `GET /api/v1/apps` 的 `buildError` 字段，前端可直接展示。
- 构建前依赖没装（无 `node_modules`）会先跑一次 `<runner> install`；包管理器按锁文件判断（pnpm / yarn / npm，缺省 pnpm）。

> pnpm 11 默认拦截依赖的构建脚本（`ERR_PNPM_IGNORED_BUILDS`），而 `pnpm build` 执行前还会做一次依赖状态检查（内部再跑 `install`，只认项目级配置，命令行 flag 和环境变量都带不进去）。所以构建器会给**独立应用目录**（不在任何已有 workspace 里）自动补一份 `pnpm-workspace.yaml`：`strictDepBuilds: false` + `allowBuilds.esbuild: true`。仓库内置应用（如 `apps/snake-demo`）在仓库 workspace 内，不会被改写。

## 用 Agent 一句话生成应用

仓库内置技能 `vico/skills/light-app-creator/`：说「做个番茄钟小应用」，Agent 会产出 `~/vico/apps/<id>/`（`app.json` + Vite 工程 + 可选 `server/index.js`），并跑自检：

```bash
npx tsx vico/skills/light-app-creator/scripts/verify-app.ts ~/vico/apps/<id>
```

脚本做五件事：结构检查 → 清单校验（`id` 必须等于目录名）→ 装依赖 + `vite build` → 检查产物资源是否为相对路径（`base: './'`）→ 载入后端确认导出 `setup`。字段与后端契约见 `vico/skills/light-app-creator/references/app-contract.md`。

## 校验

```http
GET /api/v1/apps/:id/verify
→ { id, dir, ok, issues: [{ level: "error" | "warning", message }] }
```

检查项：

- `app.json` 存在且通过 schema；`id` 与目录名一致
- 前端入口文件存在（缺失算 error，提示去构建）
- 清单声明的后端入口存在（缺失算 error）
- 后端入口能被 `import()` 且导出 `setup`（算 error）
- 生产环境下 `.ts` 后端入口（warning：`node dist/index.js` 只认 `.js/.mjs`）
- 已声明 `dev.url` 且 dist 已构建（warning：开发代理不会生效）

> 注意：`verifyApp` 会真实 `import()` 后端入口，模块顶层副作用会执行，只对可信目录调用。

## 运行时分发

- 前端：iframe 指向 `/app-static/<id>/`，`assets/` 走 `immutable` 缓存，HTML `no-cache`，无扩展名回退 `index.html`（SPA）。未构建但有 `dev.url` 时回退到应用自己的 dev server。
- 后端：`/api/apps/<id>/*` 剥掉前缀后交给应用自己的 `Hono()` 子实例；`setup(app, ctx)` 的 `ctx = { appId, dataDir, logger }`，`dataDir = ~/vico/app-data/<id>`。入口按 mtime 做 cache-buster，改动即热重载。
- 生产启动命令是 `node dist/index.js`，只能加载 `.js/.mjs` 后端入口；`.ts` 仅在 `tsx watch` 开发态可用。

## 与卡片（cards）的区别

| | 轻应用 apps | 首页卡片 cards |
| --- | --- | --- |
| 前端 | 自带 Vite 工程，产物是完整 bundle，iframe 隔离 | 单个 `web.tsx`，服务端 esbuild 现场编译成 ESM，与宿主共享 React |
| 后端 | 独立 Hono 子 app，挂 `/api/apps/<id>/*` | `server.ts` 的 fetch handler，挂 `/cards/<id>/data` |
| 清单 | `app.json` | `card.json`（含 `config` 字段声明） |
| 适合 | 完整页面级小应用 | 首页一格信息卡 |
