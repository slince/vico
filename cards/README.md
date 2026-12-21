# 卡片目录（Agent Home 自定义卡片）

一个子目录 = 一张卡片。服务端每次请求都会重新扫描这些目录，**往这里放一张卡片，刷新页面就能用**，不用改任何前后端代码。

```text
cards/
└── weather/
    ├── card.json    # 元数据 + 配置字段声明 + 缓存时长
    ├── server.ts    # 取数：export async function load({config, userId})
    └── web.tsx      # 渲染：export default function Card()
```

扫描路径（`vico/server/server.config.yaml`）：

```yaml
cards:
  scan_paths:
    - "../../cards"   # 仓库内置卡片（仓库根 cards/，与 apps/ 平级）
    - "~/vico/cards"  # 用户自定义卡片（同名卡片以靠前路径为准）
  cache_dir: ".cache/cards"
```

## card.json

```json
{
  "id": "weather",
  "version": "1.0.0",
  "title": { "zh-CN": "天气", "en": "Weather" },
  "description": { "zh-CN": "当前天气与未来几天预报" },
  "icon": "cloud-sun",
  "size": "half",
  "defaultConfig": { "location": "" },
  "config": [
    {
      "key": "location",
      "type": "string",
      "label": { "zh-CN": "城市", "en": "City" },
      "placeholder": "南京",
      "required": true
    }
  ],
  "cache": 600
}
```

| 字段 | 说明 |
| --- | --- |
| `id` | 必须与目录名一致；小写字母/数字/连字符 |
| `title` / `description` / `label` | 纯字符串或 `{ "zh-CN": …, "en": … }` |
| `icon` | 图标名，取自 `vico/web/src/cards/icons.ts` 的表，未知回落默认图标 |
| `size` | `half`（宽面板两列）或 `full`（恒整行） |
| `config` | 配置字段声明，宿主据此**自动生成配置表单**，卡片无需写表单 |
| `config[].type` | `string` / `text` / `number` / `select` / `list`（`list` 逗号或空格分隔，存为字符串数组） |
| `cache` | `/data` 结果的缓存秒数，同时用作前端轮询间隔；`0` 表示不缓存 |

## server.ts（可选）

```ts
import { CardConfigError, fetchWeather } from 'vico:server';

export async function load({ config }: { config: Record<string, unknown>; userId: string }) {
  const location = String(config.location ?? '').trim();
  if (!location) throw new CardConfigError('请先设置城市');
  return fetchWeather(location);
}
```

- 返回值原样作为 `GET /api/v1/cards/<id>/data` 的 `data` 字段。
- 抛 `CardConfigError` → 接口返回 409 + `needConfig`，前端引导用户去配置。
- `cache > 0` 时结果按「卡片 + 配置」缓存，所以 `load` 里**不要**按 `userId` 取不同数据（需要按用户隔离时把 `cache` 设为 0）。
- `vico:server` 是宿主提供的能力集合（见 `vico/server/src/cards/sdk-server.ts`），卡片不应直接连数据库。

## web.tsx（可选）

```tsx
import rt from 'vico:cards-runtime';

export default function WeatherCard() {
  const { config, onConfigure } = rt.useCardConfig();
  const { data, error, loading, reload } = rt.useCardData<{ temperature: number }>();
  // …用 rt.ui / rt.icon / rt.cn 渲染
}
```

`vico:cards-runtime` 由宿主注入（`vico/web/src/cards/runtime.ts`），提供：

- `React`、`jsxRuntime`（JSX 直接写，无需 import React）
- `cn`、`ui.{Button,Input,Label,Textarea}`、`icons` / `icon(name)`
- `useCardData()` 取数（自动轮询 + 错误/未配置状态）、`useCardConfig()`、`useCardLocale()`

组件**不接收 props**：配置与回调都从 context 取，这样一个卡片可以被同一 Agent 添加多份（如北京天气 + 南京天气）。

## 显示宽度

`card.json` 的 `size`（`half` / `full`）只是**默认宽度**。用户可以在卡片右上角菜单里逐张切换「半宽 / 全宽」，
覆盖值存在实例上（`agents.card_config` 的 `size` 字段），同一张卡片可以一张全宽、一张半宽。

## 用 Agent 一句话生成卡片

不想手写的话，直接跟 Agent 说「做一个查比特币价格的卡片」，它会按本目录的规范在
`~/vico/cards/<id>/` 下生成三件套，并跑自检脚本验证：

```bash
# 在仓库根目录执行；<id> 换成卡片目录名
npx tsx vico/skills/card-creator/scripts/verify-card.ts ~/vico/cards/<id>
```

技能说明见 `vico/skills/card-creator/SKILL.md`，契约细节见其 `references/card-contract.md`。
自检做的事：清单校验 → web 编译 → server 载入 + 用 `defaultConfig` 试跑 `load()` → 类型检查。

注意：Agent 只写 `~/vico/cards/`，仓库里的内置卡片视为源码、不通过对话修改。

## 约定与限制

- 卡片样式用 Tailwind 类名即可，`vico/web/src/index.css` 已用 `@source "../../../cards"` 把这里纳入扫描。
- 前端产物由服务端用 esbuild 现场编译（`web.tsx` → ESM bundle，`server.ts` → ESM 模块），缓存在 `vico/server/.cache/cards/`。
- **没有 HMR**：改卡片代码需要刷新页面；卡片版本用内容指纹做缓存键，改了就是新 URL。
- 卡片目录等同本地代码执行，只给自己信任的来源放卡片；`server.ts` 目前只允许 `import 'vico:server'` 与本机依赖。
- 类型检查：`cd cards && node ../vico/web/node_modules/typescript/bin/tsc -p tsconfig.json`（`vico:*` 两个虚拟模块的类型分别映射到 web 运行时与 server SDK）。
