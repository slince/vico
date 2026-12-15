/**
 * Agent id 生成 — 由 Agent 名称派生可读 slug。
 *
 * id 同时承担三个角色：数据库主键、`/agents/{id}` 路由、个人主页目录名
 * `~/vico/agents/{id}`，因此必须是「文件系统安全 + URL 安全 + 可读」的字符串。
 *
 * 规则：
 * 1. NFC 归一化、去首尾空白；
 * 2. 汉字转拼音（无声调），非中文片段原样保留、顺序不变；
 * 3. NFKD 去拉丁变音符号（`café` → `cafe`）；
 * 4. 非 `[a-z0-9]` 一律折叠为单个 `-`，去掉首尾 `-`；
 * 5. 最多保留 6 个词段、40 字符，超长在 `-` 边界截断；
 * 6. 结果为空回退 `agent`；命中保留名追加 `-agent`；
 * 7. 冲突时依次尝试 `base-2`、`base-3`…，极端情况退化为 `base-<随机4位>`。
 *
 * 不可拉丁化的文字（日文假名、韩文、西里尔文、纯 emoji）会被丢弃，
 * 若整名都不可拉丁化则落入 `agent` / `agent-2` 之类的兜底序列。
 */
import { randomUUID } from 'node:crypto';
import { pinyin } from 'pinyin-pro';

/** slug 最大长度（字符） */
const MAX_LENGTH = 40;
/** slug 最多保留的词段数 */
const MAX_WORDS = 6;
/** 顺序后缀尝试上限，超过后退化为随机后缀 */
const MAX_SEQUENTIAL = 50;
/** 随机后缀重试次数 */
const MAX_RANDOM_ATTEMPTS = 20;
/** 空名兜底 */
const FALLBACK_SLUG = 'agent';

/** 不能直接作为目录名 / 有特殊含义的 slug */
const RESERVED = new Set([
  '.',
  '..',
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'lpt1',
  'lpt2',
  'lpt3',
]);

/** 生成 4 位 base36 随机串，用于极端冲突兜底 */
function randomSuffix(): string {
  return randomUUID().replace(/-/g, '').slice(0, 4);
}

/**
 * 把 Agent 名称转换为 slug（不含冲突处理）。
 *
 * @example
 * slugifyAgentName('客服助手')        // 'ke-fu-zhu-shou'
 * slugifyAgentName('数据分析师 Agent') // 'shu-ju-fen-xi-shi-agent'
 * slugifyAgentName('Café Bot')        // 'cafe-bot'
 * slugifyAgentName('你好🎉')          // 'ni-hao'
 * slugifyAgentName('🎉')              // 'agent'
 */
export function slugifyAgentName(name: string): string {
  const trimmed = (name ?? '').normalize('NFC').trim();
  if (!trimmed) return FALLBACK_SLUG;

  // 汉字转拼音；nonZh: 'consecutive' 让英文等片段整段保留，避免被逐字符拆开
  const parts = pinyin(trimmed, {
    toneType: 'none',
    type: 'array',
    nonZh: 'consecutive',
  });

  let slug = parts
    .join('-')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  // 限制词段数与总长度，截断后可能残留尾部 `-`
  slug = slug.split('-').filter(Boolean).slice(0, MAX_WORDS).join('-');
  if (slug.length > MAX_LENGTH) {
    slug = slug.slice(0, MAX_LENGTH).replace(/-+$/g, '');
  }

  if (!slug) return FALLBACK_SLUG;
  if (RESERVED.has(slug)) return `${slug}-agent`;
  return slug;
}

/**
 * 基于名称分配一个当前不存在的 id。
 *
 * @param name    Agent 名称
 * @param exists  判断 id 是否已被占用的回调（便于单测注入）
 */
export async function allocateAgentId(
  name: string,
  exists: (id: string) => Promise<boolean>,
): Promise<string> {
  const base = slugifyAgentName(name);

  if (!(await exists(base))) return base;

  for (let i = 2; i <= MAX_SEQUENTIAL; i++) {
    const candidate = `${base}-${i}`;
    if (!(await exists(candidate))) return candidate;
  }

  for (let i = 0; i < MAX_RANDOM_ATTEMPTS; i++) {
    const candidate = `${base}-${randomSuffix()}`;
    if (!(await exists(candidate))) return candidate;
  }

  throw new Error(`无法为「${name}」分配唯一的 Agent id，请换一个名称`);
}

/** 判断数据库错误是否为唯一约束冲突（libsql / sqlite 文案） */
export function isUniqueViolation(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(msg);
}