import { readFile } from 'node:fs/promises';

import {Hono} from 'hono';
import type {Variables} from '../index.js';
import {getAuthContext} from './helpers.js';
import {CardCompileError} from '../cards/compiler.js';
import {getContainer} from '../container.js';

/**
 * 卡片接口。
 *
 * 卡片实例（显示哪些卡、顺序、配置）存在 `agents.card_config`（见 `/agents/:id/cards`）；
 * 这里负责「卡片本身」：
 * - `GET /cards/registry`      可用卡片清单（前端据此渲染 ＋ 面板与卡片壳）
 * - `GET /cards/:id/bundle.js` 卡片前端 ESM 产物（浏览器 `import()` 直接加载）
 * - `GET /cards/:id/data`      调用卡片 `server.ts` 的 `load()` 取数（带 TTL 缓存）
 *
 * 卡片目录由 `vico/cards` 与 `~/vico/cards` 热扫描，新增卡片无需改这里。
 */
export function cardRoutes(app: Hono<{ Variables: Variables }>) {

  /** 数据缓存：`cardId:config` → { expiresAt, data } */
  const dataCache = new Map<string, { expiresAt: number; data: unknown }>();

  // ── 注册表 ──
  app.get('/api/v1/cards/registry', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const locale = c.req.query('locale') ?? 'zh-CN';
    return c.json(getContainer().get('cardRegistry').list(locale));
  });

  // ── 前端产物 ──
  app.get('/api/v1/cards/:id/bundle.js', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const id = c.req.param('id');
    const pkg = getContainer().get('cardRegistry').get(id);
    if (!pkg) return c.json({ error: 'card not found' }, 404);
    if (!pkg.hasWeb) return c.json({ error: 'card has no web entry' }, 404);

    try {
      const file = await getContainer().get('cardCompiler').compileWeb(pkg);
      const code = await readFile(file, 'utf8');
      return new Response(code, {
        headers: {
          'Content-Type': 'text/javascript; charset=utf-8',
          // URL 带 ?v=<指纹> 时产物不可变，否则每次校验
          'Cache-Control': c.req.query('v') === pkg.version
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        },
      });
    } catch (e) {
      const message = e instanceof CardCompileError ? e.message : 'card compile failed';
      return c.json({ error: message }, 500);
    }
  });

  // ── 卡片数据 ──
  app.get('/api/v1/cards/:id/data', async (c) => {
    const auth = await getAuthContext(c);
    if (auth instanceof Response) return auth;

    const id = c.req.param('id');
    const pkg = getContainer().get('cardRegistry').get(id);
    if (!pkg) return c.json({ error: 'card not found' }, 404);
    if (!pkg.hasServer) return c.json({ error: 'card has no server entry' }, 404);

    const config = parseConfigParam(c.req.query('config'));
    if (config instanceof Response) return config;

    const cacheKey = `${id}:${JSON.stringify(config)}`;
    const cacheTtl = pkg.manifest.cache;
    const cached = dataCache.get(cacheKey);
    if (cached && cacheTtl > 0 && cached.expiresAt > Date.now()) {
      return c.json({ data: cached.data, cached: true });
    }

    try {
      const mod = await getContainer().get('cardCompiler').loadServer(pkg);
      if (typeof mod.load !== 'function') {
        return c.json({ error: `card ${id} 未导出 load()` }, 500);
      }
      const data = await mod.load({ config, userId: auth.userId });
      if (cacheTtl > 0) {
        dataCache.set(cacheKey, { expiresAt: Date.now() + cacheTtl * 1000, data });
        // 简单上限，避免配置组合无限增长
        if (dataCache.size > 200) {
          const firstKey = dataCache.keys().next().value;
          if (firstKey) dataCache.delete(firstKey);
        }
      }
      return c.json({ data });
    } catch (e: any) {
      if (e?.name === 'CardConfigError') {
        return c.json({ error: e.message, needConfig: true }, 409);
      }
      if (e?.name === 'CardCompileError') {
        return c.json({ error: e.message }, 500);
      }
      return c.json({ error: e instanceof Error ? e.message : 'card load failed' }, 502);
    }
  });
}

/** 解析 `?config=` JSON；缺省视为 `{}`，非法返回 400 */
function parseConfigParam(raw: string | undefined): Record<string, unknown> | Response {
  if (!raw) return {};
  if (raw.length > 4096) return new Response(JSON.stringify({ error: 'config too large' }), { status: 400 });
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return new Response(JSON.stringify({ error: 'config must be an object' }), { status: 400 });
    }
    return parsed as Record<string, unknown>;
  } catch {
    return new Response(JSON.stringify({ error: 'config is not valid JSON' }), { status: 400 });
  }
}
