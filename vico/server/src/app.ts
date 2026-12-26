import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {Hono} from 'hono';
import type {Context, Next} from 'hono';
import {cors} from 'hono/cors';
import {upgradeWebSocket} from '@hono/node-server';
import {serveStatic} from '@hono/node-server/serve-static';
import {WebSocketServer} from 'ws';

import {registerRoutes} from './api/router.js';
import {registerWsRoutes} from './api/ws/router.js';
import {getContainer} from './container.js';
import type {Variables} from './index.js';

/** WebSocket 升级服务器（noServer 模式，通过 serve({ websocket }) 注入 HTTP server） */
export const wss = new WebSocketServer({ noServer: true });

/** Hono app 单例（含中间件与路由注册，模块加载即创建；由 index.ts 直接 serve） */
export const app = createApp();

/** 创建并配置 Hono app，注册所有中间件和路由 */
export function createApp(): Hono<{ Variables: Variables }> {
  const app = new Hono<{ Variables: Variables }>();

  /** 自定义错误处理 — 返回原始错误信息，方便调试 */
  app.onError((err, c) => {
    getContainer().get('logger').error({ err }, 'Unhandled error');
    const message = err instanceof Error ? err.message : 'An internal error occurred';
    const stack = err instanceof Error ? err.stack : undefined;
    return c.json(
      { error: message, stack: getContainer().getConfig('server').deploy_mode === 'private' ? stack : undefined },
      500,
    );
  });

  /** CORS — 仅 API 需要（web 版走 Vite 代理、桌面版同源，静态资源不参与）；启用 credentials 以支持 session cookie */
  app.use('/api/*', cors({ origin: '*', credentials: true }));

  /** 路径差异化限流（by IP）*/
  const rateMap = new Map<string, { count: number; resetAt: number; limit: number }>();

  // 每 5 分钟清理过期条目
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of rateMap) {
      if (now > v.resetAt) rateMap.delete(k);
    }
  }, 5 * 60 * 1000);

  /** 根据路径获取限流配额 */
  function getRateLimit(path: string, ip: string): { limit: number } {
    if (path.startsWith('/api/auth/sign-in') || path.startsWith('/api/auth/sign-up')) {
      return { limit: 5 };   // 登录/注册：防暴力破解
    }
    if (path.startsWith('/api/v1/chat')) {
      return { limit: 30 };  // Chat SSE
    }
    return { limit: 100 };   // 默认 CRUD
  }

  /** 限流只覆盖 API — 静态资源与 /health 不计入配额（否则桌面首屏加载会被 429 打断） */
  app.use('/api/*', async (c, next) => {
    const path = c.req.path;
    // 跳过 better-auth 内部路由
    if (path.startsWith('/api/auth/')) return next();

    const ip = c.req.header('x-forwarded-for') || 'unknown';
    const now = Date.now();
    const { limit } = getRateLimit(path, ip);
    const key = `${ip}:${path.startsWith('/api/auth/sign') ? 'auth' : path.startsWith('/api/v1/chat') ? 'chat' : 'default'}`;

    const entry = rateMap.get(key);
    if (!entry || now > entry.resetAt) {
      rateMap.set(key, { count: 1, resetAt: now + 60000, limit });
      c.res.headers.set('X-RateLimit-Limit', String(limit));
      c.res.headers.set('X-RateLimit-Remaining', String(limit - 1));
      return next();
    }
    if (entry.count >= entry.limit) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      c.res.headers.set('Retry-After', String(retryAfter));
      return c.json({ error: 'Too many requests' }, 429);
    }
    entry.count++;
    c.res.headers.set('X-RateLimit-Limit', String(entry.limit));
    c.res.headers.set('X-RateLimit-Remaining', String(entry.limit - entry.count));
    return next();
  });

  /** 健康检查 */
  app.get('/health', (c) => c.json({ status: 'ok' }));

  /**
   * Session 注入 — 把 better-auth 的 session/user 写入上下文。
   *
   * 覆盖 `/api/*`（业务接口）与 `/app-static/*`（轻应用 iframe 的前端资源）。
   * `/app-static/*` 的路由自己也做登录校验，但上下文里的 session 只能由这里写入，
   * 漏挂会让该路径恒定 401，应用中心里打开应用只能拿到空白 iframe（表现为黑屏）。
   */
  const injectSession = async (c: Context<{ Variables: Variables }>, next: Next) => {
    const path = c.req.path;
    // 跳过 better-auth 自身的处理路由
    if (path.startsWith('/api/auth/')) {
      return next();
    }

    const auth = getContainer().get('auth');
    const result = await auth.api.getSession({
      headers: c.req.raw.headers,
    });

    c.set('user', result?.user ?? null);
    c.set('session', result?.session ?? null);
    return next();
  };

  app.use('/api/*', injectSession);
  /** 轻应用静态托管同样需要 session —— 应用内 iframe 直接导航到该路径 */
  app.use('/app-static/*', injectSession);

  /**
   * Auth 守卫中间件 — 保护 /api/v1/* 路由。
   *
   * `/api/v1/exec/channel` 例外：这是 daemon 的入站通道，它没有浏览器 cookie，
   * 用设备 token 鉴权，且必须在升级发生前于路由内部完成（见 `api/ws/exec-channel.ts`）。
   */
  app.use('/api/v1/*', async (c, next) => {
    if (c.req.path === '/api/v1/exec/channel') return next();

    const session = c.get('session');
    const user = c.get('user');
    if (!session || !user) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    return next();
  });

  /** /api/* 路由的认证保护（跳过 /api/v1/* 和 /api/auth/*） */
  app.use('/api/*', async (c, next) => {
    const path = c.req.path;
    if (path.startsWith('/api/v1/') || path.startsWith('/api/auth/')) {
      return next();
    }
    const session = c.get('session');
    const user = c.get('user');
    if (!session || !user) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    return next();
  });

  /** 挂载 better-auth 路由处理器 */
  app.on(['POST', 'GET'], '/api/auth/*', (c) => {
    const auth = getContainer().get('auth');
    return auth.handler(c.req.raw);
  });

  /** 注册业务路由 */
  registerRoutes(app);

  /** 注册 WebSocket 路由（终端等） */
  registerWsRoutes(app, upgradeWebSocket);

  /** 桌面模式静态托管（未设置 VICO_WEB_DIST 时为空操作） */
  mountWebApp(app);

  return app;
}

/**
 * 桌面模式：由 server 自己托管 web 产物，让页面与 API 同源。
 *
 * 同源是这套桌面方案的前提 —— session cookie、`/api/v1` 相对路径、SSE、终端 WebSocket
 * 全部无需改造；代价是把静态资源纳入了 server 的路由，所以中间件在上层已按 `/api/*` 收窄。
 */
export function mountWebApp(app: Hono<{ Variables: Variables }>): void {
  const webDist = process.env.VICO_WEB_DIST?.trim();
  if (!webDist || !existsSync(join(webDist, 'index.html'))) return;

  // 产物文件名带 hash，可长缓存；index.html 不缓存（保证升级后立刻拿到新入口）
  app.use('/assets/*', async (c, next) => {
    await next();
    if (c.res.status === 200) {
      c.res.headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    }
  });
  app.use('*', serveStatic({root: webDist}));

  const indexHtml = readFileSync(join(webDist, 'index.html'), 'utf-8');
  // createBrowserRouter 是 history 模式：深链刷新必须回退 index.html
  app.get('*', (c) => {
    if (c.req.path.startsWith('/api')) return c.notFound();
    return c.html(indexHtml);
  });
}
