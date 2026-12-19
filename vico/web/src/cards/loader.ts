import {createElement, lazy, type ComponentType, type ReactNode} from 'react';

import {installCardRuntime} from './runtime';

/**
 * 卡片前端产物加载器。
 *
 * 卡片 bundle 是服务端用 esbuild 现场编出来的 ESM（`/api/v1/cards/:id/bundle.js`），
 * 浏览器原生 `import()` 直接执行；`card.json` + 代码任意变化都会换 URL 上的 `v`，
 * 天然绕开模块缓存，等于「改卡片 → 刷新页面 → 生效」。
 */

let runtimeInstalled = false;

/** 确保卡片运行时已注入（首次加载卡片前调用一次即可） */
function ensureRuntime(): void {
  if (runtimeInstalled) return;
  installCardRuntime();
  runtimeInstalled = true;
}

/** 组件缓存：`id@version` → lazy 组件 */
const componentCache = new Map<string, ComponentType>();

function toComponent(mod: { default?: unknown }): ComponentType {
  const component = mod.default;
  if (typeof component !== 'function') {
    throw new Error('卡片 bundle 必须 default 导出 React 组件');
  }
  return component as ComponentType;
}

/**
 * 取卡片组件（`React.lazy` 包装，配合 `<Suspense>` 使用）。
 *
 * @param cardId 卡片类型 id
 * @param version 卡片内容指纹（来自 `/cards/registry`）
 */
export function getCardComponent(cardId: string, version: string): ComponentType {
  ensureRuntime();
  const key = `${cardId}@${version}`;
  const cached = componentCache.get(key);
  if (cached) return cached;

  const url = `/api/v1/cards/${encodeURIComponent(cardId)}/bundle.js?v=${encodeURIComponent(version)}`;
  const Component = lazy(async () => {
    const mod = await import(/* @vite-ignore */ url);
    return { default: toComponent(mod as { default?: unknown }) };
  });
  componentCache.set(key, Component);
  return Component;
}

/** 卡片加载中的骨架（尺寸与真卡片接近，避免布局跳动） */
export function CardSkeleton(): ReactNode {
  return createElement(
    'div',
    { className: 'space-y-2 py-1' },
    createElement('div', { className: 'h-3 w-16 animate-pulse rounded bg-muted' }),
    createElement('div', { className: 'h-7 w-20 animate-pulse rounded bg-muted' }),
    createElement('div', { className: 'h-3 w-24 animate-pulse rounded bg-muted' }),
  );
}
