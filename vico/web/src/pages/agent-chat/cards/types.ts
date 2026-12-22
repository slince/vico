/**
 * Agent 首页自定义卡片的类型定义。
 *
 * 卡片的「定义」不再写在前端代码里：每个卡片是仓库根 `cards/<id>/` 目录，
 * 清单由服务端 `GET /api/v1/cards/registry` 下发（见 server `src/cards/manifest.ts`），
 * 前端只负责「把它渲染出来 + 存实例配置」。
 */

/** 卡片宽度：半宽（两列中的一格）或全宽（独占一行） */
export type CardSize = 'half' | 'full';

/** 卡片实例 —— 同一 type 可存在多份（如北京天气 + 南京天气） */
export interface AgentCardInstance {
  /** 实例 id，前端生成，用于拖拽排序与定位 */
  id: string;
  /** 卡片类型，对应 `card.json` 的 id */
  type: string;
  /** 卡片私有配置，结构由 `card.json` 的 `config` 声明 */
  config: Record<string, unknown>;
  /** 宽度覆盖：不填则用 `card.json` 的 `size`（`half` | `full`） */
  size?: CardSize;
  /** 高度覆盖（px）：不填随内容自适应；填了固定高度，内容超出内部滚动 */
  height?: number;
}

/** 卡片高度可调范围（与服务端 CARD_MIN_HEIGHT / CARD_MAX_HEIGHT 对齐） */
export const CARD_MIN_HEIGHT = 96;
export const CARD_MAX_HEIGHT = 900;

/** 单个 Agent 最多卡片数（与服务端 MAX_AGENT_CARDS 对齐） */
export const MAX_AGENT_CARDS = 12;

/** 多语言文案：纯字符串或 `{ 'zh-CN': '城市', en: 'City' }` */
export type LocalizedText = string | Record<string, string>;

/** 卡片配置字段声明（宿主据此自动生成配置表单） */
export interface CardConfigField {
  key: string;
  type: 'string' | 'text' | 'number' | 'select' | 'list';
  label: LocalizedText;
  placeholder?: string;
  options?: { value: string; label: LocalizedText }[];
  required?: boolean;
  hint?: LocalizedText;
  min?: number;
  max?: number;
}

/** 服务端下发的注册表项 */
export interface CardRegistryEntry {
  id: string;
  /** 内容指纹，用作 bundle 的缓存键 */
  version: string;
  title: LocalizedText;
  description?: LocalizedText;
  icon: string;
  size: CardSize;
  defaultConfig: Record<string, unknown>;
  config: CardConfigField[];
  /** `/data` 结果缓存秒数，用作轮询间隔 */
  cache: number;
  /** 是否必须先配置（有 required 字段） */
  requiresConfig: boolean;
  hasWeb: boolean;
  hasServer: boolean;
}

/** `/cards/registry` 响应 */
export interface CardRegistryResponse {
  cards: CardRegistryEntry[];
  /** 清单损坏的卡片目录（只在控制台提示，不阻塞面板） */
  errors: { dir: string; message: string }[];
}

/** 按语言取本地化文案 */
export function resolveLocalizedText(
  text: LocalizedText | undefined,
  locale: string,
  fallback: string,
): string {
  if (!text) return fallback;
  if (typeof text === 'string') return text;
  const normalized = locale.toLowerCase();
  const exact = Object.entries(text).find(([key]) => key.toLowerCase() === normalized);
  if (exact) return exact[1];
  const primary = normalized.split('-')[0];
  const loose = Object.entries(text).find(([key]) => key.toLowerCase().split('-')[0] === primary);
  if (loose) return loose[1];
  return Object.values(text)[0] ?? fallback;
}

/** 读取字符串配置项的便捷方法 */
export function readStringConfig(config: Record<string, unknown>, key: string): string {
  const value = config[key];
  return typeof value === 'string' ? value.trim() : '';
}
