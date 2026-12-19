/**
 * 股票行情（免 API key 的公开接口）。
 *
 * 统一走新浪行情 `hq.sinajs.cn`，三个市场同一入口：
 * - A 股 `sh600519` / `sz000001` / `bj430047`
 * - 港股 `hk00700`
 * - 美股 `gb_aapl`（对外写作 `us.AAPL`）
 *
 * 这是非官方接口（GBK 文本、需带 Referer），字段可能变化，因此解析一律防御式：
 * 单只失败只影响该条，全部失败才由路由转 502。结果做 30s 内存缓存。
 */

/** 行情缓存时长（秒级轮询） */
const CACHE_TTL_MS = 30 * 1000;
const CACHE_MAX_ENTRIES = 100;
/** 单次查询最多股票数 */
export const MAX_STOCK_SYMBOLS = 10;

const SINA_URL = 'https://hq.sinajs.cn/list=';

export type StockMarket = 'cn' | 'hk' | 'us';

export interface NormalizedSymbol {
  /** 对外展示/回传用符号（规范化后，如 sh600519 / hk00700 / us.AAPL） */
  symbol: string;
  market: StockMarket;
  /** 新浪查询用代码（如 sh600519 / hk00700 / gb_aapl） */
  upstreamCode: string;
}

export interface StockQuote {
  symbol: string;
  /** 股票名称；上游未给出时回退为 symbol */
  name: string;
  price: number | null;
  change: number | null;
  changePercent: number | null;
  market: StockMarket;
  /** 单只失败时的原因（其余字段为 null） */
  error?: string;
}

/**
 * 规范化股票代码。
 *
 * 支持写法：
 * - `sh600519` / `sz000001` / `bj430047`（A 股，带交易所前缀）
 * - `600519` / `000001`（裸 6 位，按首位推断交易所：6→sh、4/8→bj、其余→sz）
 * - `hk00700`（港股）
 * - `us.AAPL` / `AAPL`（美股）
 *
 * @returns 无法识别时返回 null
 */
export function normalizeSymbol(input: string): NormalizedSymbol | null {
  const raw = input.trim();
  if (!raw) return null;

  const lower = raw.toLowerCase();

  if (/^(sh|sz|bj)\d{6}$/.test(lower)) {
    return { symbol: lower, market: 'cn', upstreamCode: lower };
  }

  if (/^\d{6}$/.test(lower)) {
    const head = lower[0];
    const prefix = head === '6' ? 'sh' : head === '4' || head === '8' ? 'bj' : 'sz';
    return { symbol: `${prefix}${lower}`, market: 'cn', upstreamCode: `${prefix}${lower}` };
  }

  if (/^hk\d{5}$/.test(lower)) {
    return { symbol: lower, market: 'hk', upstreamCode: lower };
  }

  const usMatch = /^(?:us\.)?([a-z][a-z.-]{0,9})$/.exec(lower);
  if (usMatch) {
    return { symbol: `us.${usMatch[1].toUpperCase()}`, market: 'us', upstreamCode: `gb_${usMatch[1]}` };
  }

  return null;
}

/** 批量规范化，丢弃无法识别的项并去重 */
export function normalizeSymbols(inputs: string[]): NormalizedSymbol[] {
  const seen = new Set<string>();
  const result: NormalizedSymbol[] = [];
  for (const input of inputs) {
    const normalized = normalizeSymbol(input);
    if (!normalized || seen.has(normalized.symbol)) continue;
    seen.add(normalized.symbol);
    result.push(normalized);
    if (result.length >= MAX_STOCK_SYMBOLS) break;
  }
  return result;
}

const cache = new Map<string, { at: number; value: StockQuote[] }>();

function readCache(key: string): StockQuote[] | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return undefined;
  }
  return hit.value;
}

function writeCache(key: string, value: StockQuote[]): void {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), value });
}

/**
 * 批量查询行情。
 *
 * @throws 上游整体不可用时抛出（由路由转 502）
 */
export async function fetchQuotes(symbols: NormalizedSymbol[]): Promise<StockQuote[]> {
  if (symbols.length === 0) return [];
  const key = symbols.map((s) => s.symbol).sort().join(',');
  const cached = readCache(key);
  if (cached) return cached;

  const list = symbols.map((s) => s.upstreamCode).join(',');
  const res = await fetch(`${SINA_URL}${list}`, {
    headers: {
      // 新浪要求带上来源页，否则 403
      Referer: 'https://finance.sina.com.cn',
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
    },
  });
  if (!res.ok) throw new Error(`Sina quote failed (${res.status})`);

  const text = decodeGbk(await res.arrayBuffer());
  const quotes = symbols.map((symbol) => parseSinaQuote(symbol, text));

  writeCache(key, quotes);
  return quotes;
}

function parseSinaQuote(symbol: NormalizedSymbol, text: string): StockQuote {
  const match = new RegExp(`hq_str_${escapeRegExp(symbol.upstreamCode)}="([^"]*)"`).exec(text);
  const fields = match?.[1]?.split(',') ?? [];
  if (!match || fields.length < 4 || !fields[0]) {
    return errorQuote(symbol, 'Quote not found');
  }

  // 各市场字段位不同：
  // A 股   0 名称 / 2 昨收 / 3 当前价
  // 港股   0 英文名 / 1 中文名 / 3 昨收 / 6 当前价
  // 美股   0 名称 / 1 当前价 / 26 昨收
  let name = fields[0];
  let prevCloseRaw: string | undefined;
  let priceRaw: string | undefined;

  if (symbol.market === 'cn') {
    prevCloseRaw = fields[2];
    priceRaw = fields[3];
  } else if (symbol.market === 'hk') {
    name = fields[1] || fields[0];
    prevCloseRaw = fields[3];
    priceRaw = fields[6];
  } else {
    priceRaw = fields[1];
    prevCloseRaw = fields[26];
  }

  const prevClose = toNumber(prevCloseRaw);
  const rawPrice = toNumber(priceRaw);
  // 停牌时当前价为 0，退回昨收，避免卡片显示 0
  const price = rawPrice && rawPrice > 0 ? rawPrice : prevClose;

  return {
    symbol: symbol.symbol,
    name: name?.trim() || symbol.symbol,
    price,
    ...deriveChange(price, prevClose),
    market: symbol.market,
  };
}

function errorQuote(symbol: NormalizedSymbol, reason: string): StockQuote {
  return {
    symbol: symbol.symbol,
    name: symbol.symbol,
    price: null,
    change: null,
    changePercent: null,
    market: symbol.market,
    error: reason,
  };
}

/** GBK 解码；运行环境缺少 gbk 支持时退回 UTF-8（名称可能乱码，但价格仍可用） */
function decodeGbk(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('gbk').decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

/** 从「当前价 / 昨收」推算涨跌（各市场上游 change 字段口径不一，统一自己算） */
function deriveChange(price: number | null, prevClose: number | null) {
  if (price === null || prevClose === null || prevClose === 0) {
    return { change: null, changePercent: null };
  }
  const change = price - prevClose;
  return { change, changePercent: (change / prevClose) * 100 };
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
