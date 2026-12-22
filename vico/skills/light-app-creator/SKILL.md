---
name: light-app-creator
description: 把一句话需求变成一个可用的轻应用（light app）。用户说「做个应用」「帮我做个小工具」「在应用中心加一个 XX」「要一个 XX 页面」等希望得到独立页面级小应用时使用，产出写入 ~/vico/apps/<id>/（app.json + 前端 Vite 工程 + 可选 server/index.js），装完即可在应用中心打开。
---

# 轻应用生成器

一句话 → 一个应用目录 → 应用中心点「安装」→ 点「打开」就能用。

## 产物

```
~/vico/apps/<id>/
├── app.json                # 清单（必填）
├── package.json            # 前端工程（必填：vite + build 脚本）
├── vite.config.ts          # 必填：base: './'，产物 dist/
├── index.html              # 必填：挂载 #app
├── src/main.ts             # 前端入口（单文件足够，别拆太碎）
├── src/style.css           # 可选：纯手写 CSS，应用内自带样式体系
├── server/index.js         # 可选：后端（Hono 子 app）
└── dist/                   # 构建产物，由自检脚本生成，不用手写
```

**只写 `~/vico/apps/`。** 仓库根 `apps/` 是内置应用（`snake-demo` 等），只读：

- 用户要「改内置应用」→ 不改，另建一个不同 id 的副本并说明「内置应用是源码示例，给你复制了一份可改的」。
- 用户要「改我自己做的应用」→ 目标在 `~/vico/apps/<id>`，直接 edit。

`id` 规则：`^[a-z0-9][a-z0-9._-]*$`，**必须等于目录名**，中文需求先转拼音（`番茄钟` → `pomodoro-timer`）。扫描时仓库 `apps/` 在前、用户目录在后，**不要**复用内置应用的 id。

字段含义、后端契约、错误码拿不准时读 `vico/skills/light-app-creator/references/app-contract.md`。
**最多向用户提一个问题**（通常是「要不要存数据 / 要不要后端」），其余按默认值决定。

## 流程

1. **定形**：`id`、`name`（中文展示名）、`icon`（emoji 最省事）、`description`。判断需不需要后端：
   - 纯前端能跑（计算器、待办、计时器、转换器、画板）→ **不写 server**
   - 需要跨设备/刷新后还在的数据（排行榜、记账、收藏）→ 写 `server/index.js`，数据落 `ctx.dataDir` 下的 SQLite
   - 需要抓外部接口 → 放后端，别在前端裸调（跨域 + 密钥）
2. **写前端**：`index.html` + `src/main.ts` + `src/style.css`。默认原生 DOM + 手写 CSS，**不引 UI 框架**（少一个 install 失败点）；确实需要图表/富交互再用 npm 包，并在 `package.json` 里显式声明。
3. **写后端**（如需要）：`server/index.js`，`export default async function setup(app, ctx)`；只用 `node:` 内置模块 + Hono 的 `app.get/post`。
4. **自检**（必做，在仓库根目录执行 —— 含 `apps/` `cards/` `vico/` 的那一层）：
   ```bash
   npx tsx vico/skills/light-app-creator/scripts/verify-app.ts ~/vico/apps/<id>
   ```
   脚本会：校验清单 → `pnpm install`（首次）→ `vite build` → 载入后端确认导出 `setup` → 检查产物资源路径是否为相对路径。
   全绿才算完成。有 ✘ 就改，最多两轮；还不过就如实告诉用户卡在哪一步、贴出错误。
5. **交付**：一句话说明「应用中心刷新 → 安装 → 打开」，以及后端数据存在哪。**不要**自动替用户点安装（那会改全局状态）。

## 硬约束

| 约束 | 原因 |
|---|---|
| `vite.config.ts` 必须 `base: './'` | 应用挂在 `/app-static/<id>/` 下，绝对路径资源会 404 |
| `package.json` 必须有 `"build": "vite build"` 和 `"private": true` | 服务端构建就是跑这条脚本；`private` 防止被误发布 |
| `app.json` 的 `id` 必须等于目录名 | 否则清单非法，应用中心显示「清单无效」 |
| 后端入口文件名只能是 `server/index.js` / `.mjs` | 生产 `node dist/index.js` 加载不了 `.ts`；`.ts` 只在 dev 可用 |
| 后端只 `import 'node:xxx'` 与 hono | 入口由 vico server 进程直接 import，装不到依赖就会挂 |
| 前端调接口用 `/api/apps/<id>/...`，不要写死域名 | iframe 与宿主同源，写死域名会跨域失败 |
| 不覆盖已存在的应用目录，除非用户明确要改 | 防静默覆盖用户数据 |
| 应用文案自己带，默认中文 | 应用是独立页面，不共享宿主 i18n 词条 |

## 模板

### app.json

```json
{
  "id": "pomodoro-timer",
  "name": "番茄钟",
  "version": "1.0.0",
  "description": "25 分钟专注 + 5 分钟休息，本地记录今天的番茄数。",
  "icon": "🍅",
  "author": "you",
  "tags": ["效率", "计时"],
  "frontend": { "dist": "dist", "entry": "index.html" },
  "server": { "entry": "server/index.js" }
}
```

- 没有后端就删掉 `server` 整段（`frontend` 用默认值时也可以整段删）。
- `icon` 支持 emoji 或应用内的图片相对路径（如 `icon.png`，会被 `/app-static/<id>/icon.png` 托管）。
- 有 `dev.url` 时未构建也能开（回退到应用自己的 vite dev server），一般不用写。

### package.json

```json
{
  "name": "vico-app-pomodoro-timer",
  "private": true,
  "version": "1.0.0",
  "type": "module",
  "scripts": {
    "dev": "vite --port 5180",
    "build": "vite build"
  },
  "devDependencies": {
    "vite": "^6.0.0"
  }
}
```

`dev` 端口每个应用挑一个不冲突的（5180、5181…）。

### vite.config.ts

```ts
import { defineConfig } from 'vite';

/** 轻应用：相对路径产物 + 开发态把 /api 代理到 vico server */
export default defineConfig({
  base: './',
  server: {
    port: 5180,
    proxy: { '/api': { target: 'http://localhost:3001', changeOrigin: true } },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
```

### index.html

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>番茄钟</title>
    <link rel="stylesheet" href="./src/style.css" />
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="./src/main.ts"></script>
  </body>
</html>
```

### src/main.ts（有后端时）

```ts
/** 应用 API 前缀固定为 /api/apps/<id>，由 vico 注入到应用自己的后端 */
const API = '/api/apps/pomodoro-timer';

const app = document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML = `
  <main class="card">
    <p class="label">今天完成</p>
    <p class="count" id="count">–</p>
    <button class="primary" id="done">记一个番茄</button>
  </main>
`;

async function loadCount() {
  const res = await fetch(`${API}/today`, { credentials: 'include' });
  if (!res.ok) throw new Error(`加载失败：${res.status}`);
  const body = (await res.json()) as { count: number };
  document.querySelector('#count')!.textContent = String(body.count);
}

document.querySelector('#done')!.addEventListener('click', async () => {
  const res = await fetch(`${API}/today`, { method: 'POST', credentials: 'include' });
  if (!res.ok) return;
  await loadCount();
});

loadCount().catch((err: Error) => {
  app.innerHTML = `<p class="error">${err.message}</p>`;
});
```

纯前端应用就省掉 fetch，直接算。

### server/index.js

```js
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * @param {import('hono').Hono} app vico 注入的子 app，已挂在 /api/apps/<id>/ 下
 * @param {{ appId: string, dataDir: string, logger: import('pino').Logger }} ctx
 */
export default async function setup(app, ctx) {
  // 应用私有持久目录，重启不丢
  const db = new DatabaseSync(join(ctx.dataDir, 'data.db'));
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('CREATE TABLE IF NOT EXISTS pomodoro (day TEXT PRIMARY KEY, count INTEGER NOT NULL)');

  const today = () => new Date().toLocaleDateString('sv-SE'); // 本地时区的 YYYY-MM-DD
  const get = db.prepare('SELECT count FROM pomodoro WHERE day = ?');
  const bump = db.prepare(
    `INSERT INTO pomodoro (day, count) VALUES (?, 1)
     ON CONFLICT(day) DO UPDATE SET count = count + 1`,
  );

  app.get('/today', (c) => c.json({ count: get.get(today())?.count ?? 0 }));
  app.post('/today', (c) => {
    bump.run(today());
    return c.json({ ok: true });
  });
}
```

- `setup` 可以是 `export default`，也可以具名 `export function setup`，两者都认。
- 路由不要再带 `/api/apps/<id>` 前缀 —— vico 已剥掉。
- `ctx.logger` 是 pino logger，打日志用它；`ctx.dataDir` 目录已创建好。
- 导出 `setup` 之外的顶层副作用会跟着 server 启动跑一次，别在里面做重活。

## 常见返工点

- `base` 忘了设成 `'./'` → 打开空白页，控制台一堆 `/assets/xxx.js` 404。自检脚本会检查产物并报出来。
- `app.json` 的 `id` 与目录名不一致 → 应用中心显示「清单无效」。
- 后端写成 `server/index.ts` → 开发态能跑、生产直接起不来（构建提示里也能看到）。
- 前端 `fetch('http://localhost:3001/api/...')` → iframe 里跨域被拒。统一用 `/api/apps/<id>/...` 相对路径。
- `package.json` 少了 `build` 脚本 → 服务端回退 `vite exec build`，依赖没装时报错很难看懂。
- 把状态塞进 `localStorage` 又指望跨设备同步 → 说明存哪、为什么；要同步就上后端 + SQLite。
