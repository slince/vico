import {z} from 'zod';

/**
 * Agent 首页自定义卡片（`agents.card_config`）。
 *
 * 卡片是可插拔的文件系统插件（仓库根 `cards/` 与 `~/vico/cards`），服务端不为类型维护白名单：
 * 类型是否还存在由前端注册表决定，缺失时前端跳过渲染，但不删除实例数据
 * （卡片目录临时移除再放回来，配置和位置都还在）。
 */
export type AgentCardType = string;

/** 单张卡片实例：同一 type 可存在多份（如北京天气 + 南京天气） */
export interface AgentCardInstance {
  /** 实例 id（前端生成，nanoid/uuid），用于拖拽排序与定位 */
  id: string;
  type: AgentCardType;
  /** 卡片私有配置，结构由各卡片自己定义（天气: { location }；股票: { symbols }） */
  config: Record<string, unknown>;
  /** 宽度覆盖：不填则用 `card.json` 的 `size` */
  size?: 'half' | 'full';
  /** 高度覆盖（px）：不填则随内容自适应；填了就固定高度、内容超高内部滚动 */
  height?: number;
}

/** 单个 Agent 最多卡片数 */
export const MAX_AGENT_CARDS = 12;
/** 单张卡片配置序列化后的字节上限 */
export const MAX_CARD_CONFIG_BYTES = 4096;
/** 卡片高度可调范围（px） */
export const CARD_MIN_HEIGHT = 96;
export const CARD_MAX_HEIGHT = 900;

const cardInstanceSchema = z.object({
  id: z.string().min(1).max(64),
  type: z.string().min(1).max(64),
  config: z.record(z.string(), z.unknown()).optional().default({}),
  // 非法宽度不连累整条实例：catch 成 undefined，宽度回落到清单默认值
  size: z.enum(['half', 'full']).optional().catch(undefined),
  // 高度同理会容错：越界或非法值只是丢掉高度，卡片回到自适应
  height: z.number().int().min(CARD_MIN_HEIGHT).max(CARD_MAX_HEIGHT).optional().catch(undefined),
});

/** 写入校验：整体替换该 Agent 的卡片列表 */
export const cardsInputSchema = z.object({
  cards: z.array(cardInstanceSchema).max(MAX_AGENT_CARDS),
});

export type CardsInput = z.infer<typeof cardsInputSchema>;

/**
 * 解析 `agents.card_config` 字符串。
 *
 * 脏数据 / 空串 / 非数组一律返回空数组 —— 卡片是展示增强，配置坏了只降级不阻断；
 * 未知 type（前端已下线某卡片）在读取侧丢弃，避免渲染空壳。
 */
export function parseAgentCards(raw: string | null | undefined): AgentCardInstance[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const cards: AgentCardInstance[] = [];
  for (const item of parsed.slice(0, MAX_AGENT_CARDS)) {
    const result = cardInstanceSchema.safeParse(item);
    if (!result.success) continue;
    cards.push({
      id: result.data.id,
      type: result.data.type,
      config: result.data.config ?? {},
      // 只在实例真的覆盖过宽度/高度时才落这些字段，保持存量数据结构不变
      ...(result.data.size ? { size: result.data.size } : {}),
      ...(result.data.height ? { height: result.data.height } : {}),
    });
  }
  return cards;
}

/**
 * 把卡片列表序列化成可落库的字符串。
 *
 * 空列表返回 null（清空列），与 voice_config 的处理保持一致。
 */
export function serializeAgentCards(cards: AgentCardInstance[]): string | null {
  if (cards.length === 0) return null;
  return JSON.stringify(cards);
}

/** 校验单张卡片 config 体积，超限返回 true */
export function isCardConfigTooLarge(config: Record<string, unknown>): boolean {
  return Buffer.byteLength(JSON.stringify(config), 'utf8') > MAX_CARD_CONFIG_BYTES;
}
