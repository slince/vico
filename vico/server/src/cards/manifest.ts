import { z } from 'zod';

/**
 * 卡片清单（仓库根 `cards/<id>/card.json`，或用户目录 `~/vico/cards/<id>/card.json`）。
 *
 * 与轻应用 `app.json` 同构：一个目录 = 一张卡片，目录名必须与 `id` 一致。
 * 扫描与校验在 `registry.ts`，编译与运行在 `compiler.ts`。
 */

/** 多语言文案：既接受纯字符串，也接受 `{ 'zh-CN': '城市', en: 'City' }` */
export const localizedTextSchema = z.union([
  z.string(),
  z.record(z.string(), z.string()),
]);

export type LocalizedText = z.infer<typeof localizedTextSchema>;

/** 配置字段描述 — 宿主据此自动生成配置表单 */
export const cardConfigFieldSchema = z.object({
  /** 写入 `config` 的字段名 */
  key: z.string().min(1),
  /** 控件类型 */
  type: z.enum(['string', 'text', 'number', 'select', 'list']).default('string'),
  /** 字段标签 */
  label: localizedTextSchema,
  placeholder: z.string().optional(),
  /** `select` 的候选项 */
  options: z
    .array(z.object({ value: z.string(), label: localizedTextSchema }))
    .optional(),
  /** 是否必填（未填则视为「未配置」，卡片显示引导） */
  required: z.boolean().default(false),
  /** 字段下方的说明 */
  hint: localizedTextSchema.optional(),
  /** 数值边界（`type: 'number'`） */
  min: z.number().optional(),
  max: z.number().optional(),
});

export type CardConfigField = z.infer<typeof cardConfigFieldSchema>;

export const cardManifestSchema = z.object({
  /**
   * 卡片类型 id，同时是目录名与 `agents.card_config[].type` 的取值。
   * 只允许小写字母/数字/连字符，保证能安全拼进文件路径与 URL。
   */
  id: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,39}$/, 'id 只能是小写字母/数字/连字符，且以字母开头'),
  version: z.string().default('0.0.0'),
  /** 卡片标题 */
  title: localizedTextSchema,
  /** 「＋ 添加卡片」面板里的说明 */
  description: localizedTextSchema.optional(),
  /** 图标名（对应前端 `cards/icons.ts` 的映射表，未知则回落默认图标） */
  icon: z.string().default('square-dashed'),
  /** `half` 与另一张半宽卡并排，`full` 恒整行 */
  size: z.enum(['half', 'full']).default('half'),
  /** 新添加卡片时的初始配置 */
  defaultConfig: z.record(z.string(), z.unknown()).default({}),
  /** 配置字段；为空表示该卡片无需配置 */
  config: z.array(cardConfigFieldSchema).default([]),
  /** `/data` 结果的缓存秒数；0 表示不缓存 */
  cache: z.number().int().min(0).max(86400).default(60),
  /** 保留字段：卡片作者/来源，仅展示用 */
  author: z.string().optional(),
});

export type CardManifest = z.infer<typeof cardManifestSchema>;

/** 一张已扫描到的卡片包 */
export interface CardPackage {
  manifest: CardManifest;
  /** 卡片目录绝对路径 */
  dir: string;
  /** 内容指纹（清单 + web + server 的 mtime/size），前端拿它做 bundle 缓存键 */
  version: string;
  /** 是否有 `web.tsx`（无则宿主只渲染占位） */
  hasWeb: boolean;
  /** 是否有 `server.ts`（决定 `/data` 是否可用） */
  hasServer: boolean;
}

/** 扫描结果：成功扫描到的卡片 + 坏卡片（清单非法/目录冲突） */
export interface CardScanResult {
  cards: CardPackage[];
  errors: { dir: string; message: string }[];
}

/** 下发给前端的注册表项 */
export interface CardRegistryEntry {
  id: string;
  version: string;
  title: LocalizedText;
  description?: LocalizedText;
  icon: string;
  size: 'half' | 'full';
  defaultConfig: Record<string, unknown>;
  config: CardConfigField[];
  /** `/data` 结果缓存秒数，前端用作轮询间隔 */
  cache: number;
  /** 是否需要配置后才能展示（有 required 字段） */
  requiresConfig: boolean;
  hasWeb: boolean;
  hasServer: boolean;
}

/** 按语言取本地化文案，缺省回落第一条或 id */
export function resolveLocalizedText(
  text: LocalizedText | undefined,
  locale: string,
  fallback: string,
): string {
  if (!text) return fallback;
  if (typeof text === 'string') return text;
  const normalized = locale.toLowerCase();
  // 先精确匹配（zh-cn / zh-tw），再退到主语言（zh），最后取第一条
  const exact = Object.entries(text).find(([key]) => key.toLowerCase() === normalized);
  if (exact) return exact[1];
  const primary = normalized.split('-')[0];
  const loose = Object.entries(text).find(([key]) => key.toLowerCase().split('-')[0] === primary);
  if (loose) return loose[1];
  return Object.values(text)[0] ?? fallback;
}
