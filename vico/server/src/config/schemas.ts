/**
 * server 应用层配置段 schema — 通过 provider 注册进 boot 容器。
 *
 * framework 段（agent/skills/memory/model/rag/tool/fs/bash/checkpoint/storage）由
 * `@vico/boot` 的 `createVicoContainer` 定义；这里只声明 server 专属的应用层段，
 * 并通过 `ServerConfigKeys` 扩展 framework 段映射，让 `getConfig('database')` /
 * `getConfig('upload')` 等在容器上类型可用。
 */
import { z } from 'zod';
import type { VicoConfigKeys } from '@vico/boot';

/** HTTP 服务配置 */
export const serverSchema = z.object({
  port: z.number().default(3001),
  deploy_mode: z.enum(['private', 'saas']).default('private'),
});

/** 认证配置（会话有效期等） */
export const authSchema = z.object({
  session_expiry_days: z.number().default(7),
});

/** 数据库连接配置（libsql url） */
export const databaseSchema = z.object({
  url: z.string().default('file:./data/vico.db'),
});

/** 知识库文件持久化存储配置（local / s3） */
export const fileStorageSchema = z.object({
  type: z.enum(['local', 's3']).default('local'),
  root: z.string().default('./data/storage'),
  endpoint: z.string().optional(),
  region: z.string().optional(),
  access_key_id: z.string().optional(),
  secret_access_key: z.string().optional(),
  bucket: z.string().optional(),
});

/** 文件上传配置 */
export const uploadSchema = z.object({
  max_size_bytes: z.number().default(50 * 1024 * 1024),
  allowed_mime_types: z.array(z.string()).default([
    'application/pdf',
    'text/plain',
    'text/markdown',
    'text/csv',
    'text/x-python',
    'text/javascript',
    'application/json',
  ]),
});

/** 轻应用托管配置（应用扫描目录 + 应用私有数据目录） */
export const appsSchema = z.object({
  /** 扫描根目录：仓库 `apps/` + 用户目录 `~/vico/apps`（同名以靠前为准） */
  scan_paths: z.array(z.string()).default(['../../apps', '~/vico/apps']),
  /** 应用私有数据目录（每个应用一个子目录） */
  data_dir: z.string().default('~/vico/app-data'),
  /** 安装时若前端产物缺失，自动执行一次前端构建 */
  auto_build: z.boolean().default(true),
  /** 单次构建超时（毫秒） */
  build_timeout_ms: z.number().int().positive().default(180_000),
});

/**
 * 卡片（Agent Home 自定义卡片）配置。
 *
 * 一个卡片 = 一个目录（`card.json` + `web.tsx` + `server.ts`），server 与 web 都按目录热发现：
 * 仓库内置卡片放在仓库根 `cards/`（与 `apps/` 平级）。
 * - `scan_paths`：扫描根目录，先到先得（同名卡片以靠前路径为准）；相对路径以 server 包根为准；
 * - `cache_dir`：编译产物落盘目录（web 的 ESM bundle / server 的 ESM 模块）。
 */
export const cardsSchema = z.object({
  scan_paths: z.array(z.string()).default(['../../cards', '~/vico/cards']),
  cache_dir: z.string().default('.cache/cards'),
});

/** 对话流配置 */
export const chatSchema = z.object({
  /**
   * 客户端断开（切会话 / 刷新 / 代理抖动）时如何处理正在执行的 run：
   * - `detach`（默认）：只停止往前端转发，run 继续执行并正常落库 —— 多会话并行执行的前提；
   * - `abort`：级联取消上游 run（历史行为，适合「断开即代表用户放弃」的部署）。
   */
  on_disconnect: z.enum(['detach', 'abort']).default('detach'),
});

/** server 配置段映射：framework 段 + 应用层专属段 */
export interface ServerConfigKeys extends VicoConfigKeys {
  server: typeof serverSchema;
  auth: typeof authSchema;
  database: typeof databaseSchema;
  file_storage: typeof fileStorageSchema;
  upload: typeof uploadSchema;
  apps: typeof appsSchema;
  cards: typeof cardsSchema;
  chat: typeof chatSchema;
}

/** 对话流配置切片 */
export type ChatConfig = z.infer<typeof chatSchema>;

/** 文件持久化存储配置切片（供 StorageManager 构造注入） */
export type FileStorageConfig = z.infer<typeof fileStorageSchema>;

/** 文件上传配置切片（供 KnowledgeManager 构造注入） */
export type UploadConfig = z.infer<typeof uploadSchema>;

/** 轻应用托管配置切片（供 AppManager 构造注入） */
export type AppsConfig = z.infer<typeof appsSchema>;

/** 卡片配置切片（供 CardRegistry / CardCompiler 构造注入） */
export type CardsConfig = z.infer<typeof cardsSchema>;
