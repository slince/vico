import {CardConfigError, fetchQuotes, MAX_STOCK_SYMBOLS, normalizeSymbols} from 'vico:server';

/**
 * 股票卡片取数。
 *
 * 行情源（新浪）与编码处理都在宿主 `vico:server` 里，卡片只做「配置 → 代码」的转换。
 */
export async function load({config}: {config: Record<string, unknown>; userId: string}) {
  const raw = Array.isArray(config.symbols) ? config.symbols : [];
  const inputs = raw
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);

  if (inputs.length === 0) throw new CardConfigError('请先添加自选代码');

  const symbols = normalizeSymbols(inputs.slice(0, MAX_STOCK_SYMBOLS));
  if (symbols.length === 0) throw new CardConfigError('没有可识别的代码，试试 sh600519 / hk00700 / us.AAPL');

  return {quotes: await fetchQuotes(symbols)};
}
