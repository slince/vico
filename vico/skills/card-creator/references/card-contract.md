# 卡片契约速查（写卡遇到细节问题时看这里）

来源：`vico/server/src/cards/manifest.ts`（清单 schema）、`vico/web/src/cards/runtime.ts`（前端运行时）、
`vico/server/src/cards/sdk-server.ts`（服务端 SDK）。完整规范见仓库根 `cards/README.md`。

## card.json 全字段

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `id` | string | 必填 | `^[a-z][a-z0-9-]{0,39}$`，**必须等于目录名**，也是 `agents.card_config[].type` |
| `version` | string | `0.0.0` | 仅展示用；前端缓存键用的是内容指纹，不是这个 |
| `title` | 多语言 | 必填 | 卡片标题，显示在卡片左上角 |
| `description` | 多语言 | — | 「＋ 添加卡片」面板里的说明 |
| `icon` | string | `square-dashed` | 必须是 `web/src/cards/icons.ts` 里有的名字，未知回落默认 |
| `size` | `half` \| `full` | `half` | 默认宽度；用户可在卡片菜单里逐张覆盖 |
| `defaultConfig` | object | `{}` | 新添加时的初始配置 |
| `config` | 字段数组 | `[]` | 见下 |
| `cache` | number | `60` | `/data` 缓存秒数，0–86400；前端据此定轮询间隔 |
| `author` | string | — | 保留字段，仅展示 |

多语言写法：`"城市"` 或 `{"zh-CN":"城市","zh-TW":"城市","en":"City"}`。
取文案顺序：精确匹配语言 → 主语言（`zh`）→ 第一条。

## config 字段

| 字段 | 说明 |
|---|---|
| `key` | 写进 `config` 的键名，卡片里 `config.key` 取 |
| `type` | `string` / `text`（多行）/ `number` / `select` / `list`（多值字符串数组） |
| `label` | 多语言标签 |
| `placeholder` | 占位提示 |
| `options` | `select` 用，`{value, label}` 数组 |
| `required` | 必填；**任一字段必填即视为这张卡「需要配置」**，添加后自动弹配置框 |
| `hint` | 多语言说明，显示在控件下方 |
| `min` / `max` | `number` 的边界 |

表单值的转换规则（`CardConfigDialog`）：
`list` 按 `/[\s,，、]+/` 切分 → trim → 去重成 `string[]`；`number` 转数字，空串变 undefined；
其余 trim。空串 / 空数组在提交时直接丢掉，不留空键。单卡配置序列化后 ≤ 4KB。

## web.tsx 可用能力

只 import `vico:cards-runtime`，拿到的 `rt`（`CardRuntime`）：

| 成员 | 用途 |
|---|---|
| `rt.React` | React 本体（**不要** `import React from 'react'`，避免多实例） |
| `rt.cn(...)` | 类名合并（clsx + tailwind-merge） |
| `rt.icon(name)` | 按名取 lucide 图标组件，未知回落默认 |
| `rt.ui.{Button,Input,Label,Textarea}` | 宿主 UI 组件 |
| `rt.useCardData<T>()` | 取数：`{data, error, needConfig, loading, refreshing, reload}`，按 `cache` 自动轮询 |
| `rt.useCardConfig()` | `{config, onConfigure}`，`config` 是实例配置 |
| `rt.useCardLocale()` | 当前语言 `zh-CN` / `zh-TW` / `en`，切语言会触发重渲染 |

默认导出必须是组件：`export default function Card()`，**不接 props**。

JSX 可用（编译时 `jsx: automatic`，jsx-runtime 由注入的运行时提供）。样式只用 Tailwind 类名，
类名必须出现在卡片源码里（宿主用 `@source` 扫目录），动态拼出来的类名不会被生成。

## server.ts 可用能力

```ts
import {CardConfigError, fetchWeather, fetchQuotes, /* … */} from 'vico:server';

export async function load({config, userId}: {config: Record<string, unknown>; userId: string}) { … }
```

- 只能拿到 `config` 和 `userId`，**没有**数据库、容器、文件系统。
- `vico:server` 目前导出：`fetchWeather` / `getWeatherCondition`（天气）、`fetchQuotes` /
  `normalizeSymbol` / `normalizeSymbols` / `MAX_STOCK_SYMBOLS`（行情）、`CardConfigError`。
- 想取别的数据：直接用原生 `fetch` + `AbortSignal.timeout(ms)`，返回值自己收敛。
- 抛 `CardConfigError` → 路由回 409，前端 `needConfig: true`（引导去配置）；
  抛普通 `Error` → 502，前端显示错误态 + 重试按钮。
- 返回值就是前端 `useCardData<T>()` 的 `data`，两边形状要对齐。

## 接口与错误码（排查用）

| 接口 | 说明 |
|---|---|
| `GET /api/v1/cards/registry?locale=` | 所有可用卡片（热扫描，含 `version` 指纹与 `requiresConfig`） |
| `GET /api/v1/cards/:id/bundle.js?v=` | 前端 ESM bundle；`v` 等于当前 version 时强缓存 |
| `GET /api/v1/cards/:id/data?config=<json>` | 调 `server.ts` 的 `load()`，按 `cache` 缓存 |

| 状态 | 含义 |
|---|---|
| 409 + `needConfig` | 卡片抛了 `CardConfigError`（一般是必填配置没填） |
| 500 | 卡片代码编译失败，看错误信息里的行号 |
| 502 | `load()` 抛了普通错误（上游挂了 / 代码 bug） |

## 常见约束

- `card.json` 的 `id` 与目录名不一致 → 扫描直接跳过，卡片不出现。
- 引入未安装的 npm 包 → web 编译会内联失败或 server 运行时 `ERR_MODULE_NOT_FOUND`。
- 卡片没有 `web.tsx` → 添加后只显示「这张卡片缺少前端入口」。
- 改卡片代码**没有 HMR**：内容变了会生成新指纹 → 刷新页面即拉新 bundle。
- 扫描顺序是仓库 `cards/` 在前、`~/vico/cards` 在后，**同名以靠前为准**，所以自定义卡不要占用内置卡的 id。
