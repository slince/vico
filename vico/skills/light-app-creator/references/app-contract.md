# 轻应用契约

面向生成轻应用的 Agent：清单字段、后端契约、托管规则、可用的宿主能力边界。

## 1. 目录与扫描

```
~/vico/apps/<id>/          # 用户应用（本技能写这里）
<repo>/apps/<id>/          # 仓库内置示例（只读）
```

`server.config.yaml`：

```yaml
apps:
  scan_paths:
    - "../../apps"       # 仓库内置，优先
    - "~/vico/apps"      # 用户目录
  data_dir: "~/vico/app-data"
  auto_build: true       # 安装时前端产物缺失会自动构建
  build_timeout_ms: 180000
```

- 同名应用**以靠前的扫描路径为准**，所以不要复用内置 id。
- 应用目录里有 `app.json` 才会被扫到；`.开头的目录`、`node_modules`、`dist` 会被跳过。

## 2. app.json 字段

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `id` | string | 必填 | `^[a-z0-9][a-z0-9._-]*$`，长度 ≤64，**必须等于目录名** |
| `name` | string | 必填 | 展示名（中文没问题），≤64 |
| `version` | string | `0.0.0` | 展示用 |
| `description` | string | `''` | 一句话说明 |
| `icon` | string | `🧩` | emoji，或应用内图片的相对路径 |
| `author` | string | 无 | 可选 |
| `tags` | string[] | `[]` | 应用中心筛选用 |
| `frontend.dist` | string | `dist` | 前端产物目录（相对应用根） |
| `frontend.entry` | string | `index.html` | 入口文件 |
| `server.entry` | string | 自动探测 | 缺省依次找 `server/index.ts` → `.mjs` → `.js` |
| `dev.url` | string | 无 | 开发态前端地址；未构建时前端回退到这里 |

清单非法（id 不匹配、字段类型错）时应用中心显示「清单无效」，不可安装。

## 3. 后端契约

入口导出（两种都认）：

```js
export default async function setup(app, ctx) {}
// 或
export async function setup(app, ctx) {}
```

`ctx`：

| 字段 | 说明 |
|---|---|
| `appId` | 应用 id |
| `dataDir` | 应用私有持久目录 `~/vico/app-data/<id>`，已创建 |
| `logger` | pino logger（`info/warn/error`） |

**路由**：`app` 已挂载在 `/api/apps/<id>`，写 `app.get('/today')` 对应外部 `GET /api/apps/<id>/today`。不要再写全路径。

**生命周期**：安装/启用后首次请求时 `import()` 一次 `setup`，实例缓存按入口 mtime 失效（改文件即热重载）。`setup` 里的顶层副作用会在加载时执行一次。

**可用依赖**：`node:` 内置模块（`node:sqlite`、`node:fs`、`node:path`、`node:crypto`…）。Hono 从注入的 `app` 上已有，不需要 import。第三方包要么放应用自己的 `package.json`，要么就别用 —— 入口由 vico server 进程直接 import，解析不到就 502。

**生产限制**：`node dist/index.js` 只加载 `.js` / `.mjs`，`.ts` 入口仅 `tsx watch` 开发态可用。

## 4. 前端托管与取数

- 页面地址：`/app-static/<id>/`，iframe 内嵌；`assets/` 打 `immutable` 缓存，HTML `no-cache`，无扩展名回退 `index.html`（SPA 路由可用）。
- 因此 **`base` 必须是 `'./'`**，产物资源全走相对路径。
- 接口调用：`fetch('/api/apps/<id>/xxx', { credentials: 'include' })`，与宿主同源，session cookie 直接带上。
- 未构建且清单有 `dev.url` 时，`LightApp` 页面回退到应用的 vite dev server（仅开发用）。

## 5. 状态与权限

- 安装状态存服务端 `light_apps` 表，全局共享：**只有管理员**能安装/卸载/启停/构建。
- 应用数据由应用自己管（SQLite 放 `ctx.dataDir`），卸载**不会**删除 `~/vico/app-data/<id>`。
- 应用内前端拿不到宿主 React 组件、路由、i18n；它就是一张独立网页。

## 6. 构建与校验

```bash
# CLI（仓库根）
pnpm --filter @vico/server app:build <id>

# HTTP（管理员）
POST /api/v1/apps/<id>/build     # { ok, command, durationMs, output, frontendBuilt, entry }
GET  /api/v1/apps/<id>/verify    # { ok, issues: [{level, message}] }
```

构建 = `package.json` 的 `build` 脚本（无则回退 `<runner> exec vite build`）；没有 `node_modules` 时先跑一次 `<runner> install`。包管理器按锁文件判断：`pnpm-lock.yaml` / `yarn.lock` / `package-lock.json`，缺省 pnpm。

校验项与级别：

| 检查 | 级别 |
|---|---|
| `app.json` 存在且合法、id 匹配目录名 | error |
| 前端入口文件存在（`dist/index.html`） | error |
| 清单声明的后端入口存在 | error |
| 后端入口能 `import()` 且导出 `setup` | error |
| 生产环境 `.ts` 后端入口 | warning |
| 声明了 `dev.url` 但 dist 已构建 | warning |

`verifyApp` 会真实 `import()` 后端入口，所以那里不要写破坏性操作。
