/**
 * 卡片服务端 SDK —— 卡片 `server.ts` 里 `import { … } from 'vico:server'` 即可拿到
 * 宿主提供的能力。编译时 esbuild 会把该模块别名指向本文件并打进卡片产物。
 *
 * 约定：这里只暴露「取数/工具」类纯能力，不暴露数据库与容器，避免卡片越权。
 */
export {
  fetchWeather,
  getWeatherCondition,
  type WeatherSnapshot,
  type WeatherCurrent,
  type WeatherDaily,
} from '../services/weather.js';

export {
  fetchQuotes,
  normalizeSymbol,
  normalizeSymbols,
  MAX_STOCK_SYMBOLS,
  type StockQuote,
  type StockMarket,
  type NormalizedSymbol,
} from '../services/stocks.js';

/** 卡片未配置好时的统一错误类型，路由会把它转成 409（前端显示「去配置」） */
export class CardConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CardConfigError';
  }
}
