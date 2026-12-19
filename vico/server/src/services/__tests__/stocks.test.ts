import { describe, expect, it } from 'vitest';

import { MAX_STOCK_SYMBOLS, normalizeSymbol, normalizeSymbols } from '../stocks.js';

describe('normalizeSymbol', () => {
  it('带交易所前缀的 A 股原样保留', () => {
    expect(normalizeSymbol('SH600519')).toEqual({
      symbol: 'sh600519',
      market: 'cn',
      upstreamCode: 'sh600519',
    });
    expect(normalizeSymbol('bj430047')?.symbol).toBe('bj430047');
  });

  it('裸 6 位按首位推断交易所', () => {
    expect(normalizeSymbol('600519')?.symbol).toBe('sh600519');
    expect(normalizeSymbol('000001')?.symbol).toBe('sz000001');
    expect(normalizeSymbol('300750')?.symbol).toBe('sz300750');
    expect(normalizeSymbol('430047')?.symbol).toBe('bj430047');
    expect(normalizeSymbol('830799')?.symbol).toBe('bj830799');
  });

  it('港股与美股', () => {
    expect(normalizeSymbol('hk00700')).toEqual({
      symbol: 'hk00700',
      market: 'hk',
      upstreamCode: 'hk00700',
    });
    expect(normalizeSymbol('us.AAPL')).toEqual({
      symbol: 'us.AAPL',
      market: 'us',
      upstreamCode: 'gb_aapl',
    });
    expect(normalizeSymbol('tsla')).toEqual({
      symbol: 'us.TSLA',
      market: 'us',
      upstreamCode: 'gb_tsla',
    });
  });

  it('无法识别的输入返回 null', () => {
    expect(normalizeSymbol('')).toBeNull();
    expect(normalizeSymbol('   ')).toBeNull();
    expect(normalizeSymbol('12345')).toBeNull();
    expect(normalizeSymbol('贵州茅台')).toBeNull();
  });
});

describe('normalizeSymbols', () => {
  it('去重并保持入参顺序', () => {
    const list = normalizeSymbols(['600519', 'sh600519', 'AAPL', 'us.aapl']);
    expect(list.map((s) => s.symbol)).toEqual(['sh600519', 'us.AAPL']);
  });

  it('超过上限截断，非法项被跳过', () => {
    const inputs = Array.from({ length: MAX_STOCK_SYMBOLS + 5 }, (_, i) => `${i}`.padStart(6, '0'));
    inputs.splice(2, 0, 'not-a-symbol');
    const list = normalizeSymbols(inputs);
    expect(list).toHaveLength(MAX_STOCK_SYMBOLS);
    expect(list.every((s) => s.market === 'cn')).toBe(true);
  });
});
