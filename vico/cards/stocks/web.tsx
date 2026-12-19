import rt from 'vico:cards-runtime';
import type {StockQuote} from 'vico:server';

/**
 * 股票卡片（前端）。
 *
 * 与天气卡一样只依赖宿主运行时；行情由服务端 `/cards/stocks/data` 统一取数并缓存。
 */

const {React, cn, icon} = rt;

interface StocksPayload {
  quotes: StockQuote[];
}

const TEXT: Record<string, Record<string, string>> = {
  'zh-CN': {addSymbols: '添加自选代码', error: '行情获取失败', retry: '重试'},
  'zh-TW': {addSymbols: '新增自選代碼', error: '行情取得失敗', retry: '重試'},
  en: {addSymbols: 'Add symbols', error: 'Quotes unavailable', retry: 'Retry'},
};

function useText() {
  const locale = rt.useCardLocale();
  const key = locale?.toLowerCase().startsWith('zh')
    ? locale.toLowerCase().includes('tw')
      ? 'zh-TW'
      : 'zh-CN'
    : 'en';
  return TEXT[key] ?? TEXT['zh-CN'];
}

function formatPrice(price: number | null): string {
  if (price === null) return '--';
  // 港股/美股常见三位小数以内，去掉多余的 0
  return price.toLocaleString(undefined, {maximumFractionDigits: 3});
}

export default function StocksCard() {
  const text = useText();
  const {config, onConfigure} = rt.useCardConfig();
  const rawSymbols: unknown[] = Array.isArray(config.symbols) ? config.symbols : [];
  const symbols = rawSymbols.filter((item): item is string => typeof item === 'string');
  const {data, error, needConfig, loading, refreshing, reload} =
    rt.useCardData<StocksPayload>();

  if (symbols.length === 0 || needConfig) {
    return (
      <button
        type="button"
        onClick={onConfigure}
        className="flex h-full w-full flex-col items-center justify-center gap-1.5 py-3 text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        {React.createElement(icon('settings-2'), {className: 'size-4'})}
        {text.addSymbols}
      </button>
    );
  }

  if (loading) {
    return (
      <div className="space-y-2 py-1">
        {symbols.slice(0, 3).map((symbol) => (
          <div key={symbol} className="h-4 animate-pulse rounded bg-muted" />
        ))}
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1.5 py-3 text-xs text-muted-foreground">
        <span>{text.error}</span>
        <button type="button" onClick={reload} className="flex items-center gap-1 hover:text-foreground">
          {React.createElement(icon('refresh-cw'), {
            className: cn('size-3', refreshing && 'animate-spin'),
          })}
          {text.retry}
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-1">
      {data.quotes.map((quote) => {
        const up = (quote.changePercent ?? 0) > 0;
        const down = (quote.changePercent ?? 0) < 0;
        return (
          <div key={quote.symbol} className="flex items-baseline gap-1.5 text-xs">
            <span className="min-w-0 flex-1 truncate" title={`${quote.name} ${quote.symbol}`}>
              {quote.name}
            </span>
            <span className="shrink-0 tabular-nums">{formatPrice(quote.price)}</span>
            <span
              className={cn(
                'w-14 shrink-0 text-right tabular-nums',
                up && 'text-red-600 dark:text-red-400',
                down && 'text-emerald-600 dark:text-emerald-400',
                !up && !down && 'text-muted-foreground',
              )}
            >
              {quote.changePercent === null
                ? '--'
                : `${quote.changePercent > 0 ? '+' : ''}${quote.changePercent.toFixed(2)}%`}
            </span>
          </div>
        );
      })}
    </div>
  );
}
