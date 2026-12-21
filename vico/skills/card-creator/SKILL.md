---
name: card-creator
description: 把一句话需求变成一张可用的 Agent 首页自定义卡片。用户说「做个卡片」「加一张 XX 卡片」「能不能在首页看 XX」等希望新增/修改小组件时使用，产出写入 ~/vico/cards/<id>/（card.json + web.tsx + server.ts），刷新页面即可添加。
---

# 自定义卡片生成器

一句话 → 一个卡片目录 → 刷新页面就能在「＋ 添加卡片」里看到。

## 产物

```
~/vico/cards/<id>/
├── card.json     # 元数据 + 配置字段声明（必填）
├── web.tsx       # 渲染（必填，没有它卡片是不可用的空壳）
└── server.ts     # 取数（可选；纯静态展示的卡片可以不写）
```

**只写 `~/vico/cards/`。** 仓库里的 `cards/` 是内置卡片源码，只读：

- 用户想「改内置卡」→ 不改，另建一个不同 id 的变体（`weather-office`），并如实说明「内置卡不可改，给你做了个新卡片」。
- 用户想「改我自己建的卡」→ 目标目录在 `~/vico/cards/<id>`，直接 edit。

`id` 规则：`^[a-z][a-z0-9-]{0,39}$`，**必须等于目录名**，中文名先转拼音（`天气提醒` → `weather-reminder`）。扫描顺序是仓库 `cards/` 优先，所以**不要**用内置卡的 id 建同名卡，否则你写的会被忽略。

细节拿不准（字段含义、可用 API、错误码）时读 `vico/skills/card-creator/references/card-contract.md`。
**最多向用户提一个问题**，其余按下面的默认值自行决定。

## 流程

1. **解析意图**：定 `id`、`title`（zh-CN + en 两份）、`size`（信息密集的用 `full`，单值的用 `half`）。
2. **定配置项**：用户可能需要改的参数才进 `config`（城市、代码、关键词…），必填标 `required: true`；纯展示卡写 `"config": []`。
3. **定数据源**：`server.ts` 用 `fetch` 打**免 key 的公开接口**。需要 key/登录的一律放弃，退化成 `web.tsx` 里的静态展示或换源，不要写死密钥。
4. **写三件套**：先 `write` `card.json`，再 `web.tsx`，再 `server.ts`（不需要就不写）。
5. **自检**（必做，在仓库根目录执行 —— 含 `apps/` `cards/` `vico/` 的那一层）：
   ```bash
   npx tsx vico/skills/card-creator/scripts/verify-card.ts ~/vico/cards/<id>
   ```
   全绿才算完成。有 ✘ 就改，最多两轮；还不过就如实告诉用户卡在哪一步、贴出错误。
6. **交付**：一句话说明「刷新页面，在卡片区点 ＋ 添加」，以及这张卡要填什么配置。**不要**自动把卡片挂到某个 Agent 首页。

## 硬约束

| 约束 | 原因 |
|---|---|
| 只用 `vico:cards-runtime` / `vico:server` / `react`（通过 runtime 拿），不引任何 npm 包 | 卡片在服务端用 esbuild 编译，`packages: 'external'`，没装的包运行时会炸 |
| 不写 `.css` / `.scss`，样式只用 Tailwind 类名 | 没有样式构建管线，只有宿主 CSS 会扫到卡片目录 |
| 不写 `import React from 'react'`，改用 `const {React} = rt` | 避免多份 React 实例 |
| `load()` 缺配置抛 `CardConfigError`，上游失败抛普通 `Error` | 前者路由转 409「去配置」，后者转 502「取数失败」 |
| 不覆盖已存在的卡片目录，除非用户明确要改那张卡 | 防静默覆盖 |
| 卡片文案自己带（`zh-CN` + `en`，可选 `zh-TW`），不要依赖宿主 i18n 词条 | 宿主词条不含卡片私有文案 |

## 模板

### card.json

```json
{
  "id": "bitcoin-price",
  "version": "1.0.0",
  "title": { "zh-CN": "比特币价格", "en": "Bitcoin" },
  "description": { "zh-CN": "BTC 现价与 24h 涨跌", "en": "BTC price and 24h change" },
  "icon": "line-chart",
  "size": "half",
  "defaultConfig": {},
  "config": [],
  "cache": 60
}
```

- `icon` 只能是 `web/src/cards/icons.ts` 里的名字（`sun` `cloud-rain` `line-chart` `trending-up` `calendar` `list-todo` `newspaper` `gauge` `flame` `music` `sparkles` `settings-2` `square-dashed` …），拿不准就 `square-dashed`。
- `cache`：行情类 `30`，天气类 `600`，几乎不变的 `86400`。
- 有必填配置字段时，`defaultConfig` 里给出空数组/空串之类的占位。

### web.tsx

```tsx
import rt from 'vico:cards-runtime';

const {React, cn, icon} = rt;

interface Quote { price: number; change24h: number }

export default function BitcoinCard() {
  const {config, onConfigure} = rt.useCardConfig();
  const locale = rt.useCardLocale();
  const en = !locale?.toLowerCase().startsWith('zh');
  const {data, error, needConfig, loading, refreshing, reload} =
    rt.useCardData<Quote>();

  if (loading) {
    return <div className="space-y-2 py-1">
      <div className="h-3 w-16 animate-pulse rounded bg-muted" />
      <div className="h-7 w-24 animate-pulse rounded bg-muted" />
    </div>;
  }

  if (needConfig) {
    return (
      <button type="button" onClick={onConfigure}
        className="flex h-full w-full items-center justify-center gap-1.5 py-3 text-xs text-muted-foreground hover:text-foreground">
        {React.createElement(icon('settings-2'), {className: 'size-4'})}
        {en ? 'Configure' : '去配置'}
      </button>
    );
  }

  if (error || !data) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1.5 py-3 text-xs text-muted-foreground">
        <span>{en ? 'Unavailable' : '取数失败'}</span>
        <button type="button" onClick={reload} className="flex items-center gap-1 hover:text-foreground">
          {React.createElement(icon('refresh-cw'), {className: cn('size-3', refreshing && 'animate-spin')})}
          {en ? 'Retry' : '重试'}
        </button>
      </div>
    );
  }

  const up = data.change24h >= 0;
  return (
    <div className="flex h-full flex-col justify-between">
      <p className="text-[11px] text-muted-foreground">BTC</p>
      <p className="text-2xl font-semibold leading-8 tabular-nums">
        ${data.price.toLocaleString()}
      </p>
      <p className={cn('text-[11px] tabular-nums', up ? 'text-emerald-600' : 'text-destructive')}>
        {up ? '+' : ''}{data.change24h.toFixed(2)}%
      </p>
    </div>
  );
}
```

状态四种都要有：`loading`（骨架屏）/ `needConfig`（引导去配置）/ `error`（可重试）/ 正常。

### server.ts

```ts
import {CardConfigError} from 'vico:server';

export async function load({config}: {config: Record<string, unknown>; userId: string}) {
  const res = await fetch('https://api.example.com/ticker', {signal: AbortSignal.timeout(8000)});
  if (!res.ok) throw new Error(`上游返回 ${res.status}`);
  const body = (await res.json()) as {price: number; change: number};
  if (typeof body.price !== 'number') throw new Error('上游数据格式变了');
  return {price: body.price, change24h: body.change};
}
```

- 优先选**国内可直连、免 key** 的接口（A 股可用东财/腾讯行情）；上游被墙或限流时自检只给警告，但用户体验会差。
- 只拿 `{config, userId}`，没有数据库、没有容器。
- 必填配置缺失就 `throw new CardConfigError('请先设置…')`。
- 返回值就是前端 `useCardData<T>()` 的 `data`，两边类型对齐。
- 有 `server.ts` 才有「取数」；纯静态卡不写，`web.tsx` 直接渲染。

## 常见返工点

- `id` 与目录名不一致 → 扫描直接报错，卡片不出现。
- 引了 `date-fns` / `axios` 之类的包 → 编译能过但运行时 `Cannot find module`。用原生 `fetch`、`Intl`、`Date`。
- 用了 `@/components/...` → 不保证在卡片 bundle 里可用，只用 `rt.ui`。
- 忘了 `useCardData` 的 `T` 与 `server.ts` 返回值形状对齐 → 页面显示 `undefined`。
- `card.json` 里 `config` 声明了字段但 `server.ts` 不读 → 配置改了没反应。
