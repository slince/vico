/**
 * Vico 认证模块 — 基于 better-auth
 * 提供邮箱/用户名密码认证、Session 管理
 */
import { betterAuth, type Auth, type BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { username } from 'better-auth/plugins';
import { getDb } from '../db/db.js';
import * as authSchema from '../db/auth-schema.js';

/**
 * 构建 better-auth options。
 *
 * 抽成工厂函数而非模块级常量：drizzleAdapter 初始化会调用 getDb()，而 getDb() 依赖
 * 容器的 database 配置，容器在 bootstrap() 后才可用，因此必须延迟到首次 getAuth() 调用。
 */
function createAuthOptions() {
  return {
    database: drizzleAdapter(getDb(), {
      provider: 'sqlite',
      schema: authSchema,
    }),

    /** 邮箱密码登录（同时启用 username 插件，支持用户名登录） */
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      requireEmailVerification: false,
    },

    /** 用户名登录插件 */
    plugins: [
      username({
        minUsernameLength: 2,
        maxUsernameLength: 50,
      }),
    ],

    /** 自定义用户字段 — 声明 role 以便 better-auth 在 session 输出中返回它 */
    user: {
      additionalFields: {
        role: {
          type: 'string',
          required: false,
          defaultValue: 'user',
        },
      },
    },

    /** Session 配置 — 7 天有效期，与旧 JWT token_expiry 一致 */
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
    },

    /** Cookie 配置 — 开发环境（localhost HTTP） */
    advanced: {
      cookiePrefix: 'vico',
      defaultCookieAttributes: {
        sameSite: 'lax',
        secure: false,
        httpOnly: true,
      },
      crossSubDomainCookies: {
        enabled: false,
      },
    },

    /** 信任来源：桌面壳注入 VICO_PUBLIC_ORIGIN；web 模式保留 Vite 开发域 */
    trustedOrigins: resolveTrustedOrigins(),

    /** 服务端基础 URL — 桌面下为 http://127.0.0.1:<port> */
    baseURL: resolvePublicOrigin(),

    /** 密钥 — 替代原 jwt_secret */
    secret: process.env.BETTER_AUTH_SECRET || 'dev-secret-change-me-in-production',
  } satisfies BetterAuthOptions;
}

/**
 * 对外访问地址。桌面壳以 VICO_PUBLIC_ORIGIN 注入实际监听地址（端口由主进程选定），
 * 未注入时回落 web 版默认值，保持既有行为。
 */
/** 注入的对外地址列表：桌面壳可能同时给出 loopback 与局域网地址（逗号分隔） */
function injectedOrigins(): string[] {
  const raw = process.env.VICO_PUBLIC_ORIGIN?.trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function resolvePublicOrigin(): string {
  const [first] = injectedOrigins();
  if (first) return first;
  return process.env.BETTER_AUTH_URL || 'http://localhost:3001';
}

/**
 * 可信来源列表。
 *
 * 桌面模式下同一服务会同时以 127.0.0.1 与 localhost 被访问，两者在浏览器语义里是
 * 不同 origin，因此按端口一并放行；web 模式继续信任 Vite 开发服务器。
 */
function resolveTrustedOrigins(): string[] {
  const injected = injectedOrigins();
  if (!injected.length) {
    return [resolvePublicOrigin(), 'http://localhost:5173'];
  }

  const origins = new Set<string>(injected);
  for (const origin of injected) {
    try {
      // 同一端口下的 localhost / 127.0.0.1 在浏览器语义里是不同 origin，一并放行
      const {protocol, port} = new URL(origin);
      if (port) {
        origins.add(`${protocol}//localhost:${port}`);
        origins.add(`${protocol}//127.0.0.1:${port}`);
      }
    } catch {
      // 非法 origin 交给 better-auth 自行校验，这里不吞掉后续启动
    }
  }
  return [...origins];
}

/** better-auth 实例类型 — 由 options 字面量推导，api/handler 均为具体类型 */
export type AuthInstance = Auth<ReturnType<typeof createAuthOptions>>;

let _auth: AuthInstance | undefined;

/**
 * 获取 better-auth 实例（懒加载单例）。
 *
 * 不能在模块加载时创建：betterAuth 初始化会调用 getDb()，而 getDb() 依赖容器的
 * database 配置，容器在 bootstrap() 后才可用。首次调用发生在请求处理阶段，
 * 此时容器已就绪。
 */
export function getAuth(): AuthInstance {
  if (!_auth) {
    _auth = betterAuth(createAuthOptions());
  }
  return _auth;
}
