import {CardConfigError, fetchWeather} from 'vico:server';

/**
 * 天气卡片取数。
 *
 * 卡片后端只拿到 `config`（`card.json` 里声明的字段）与 `userId`；
 * 取数能力由宿主 SDK `vico:server` 提供，第三方接口与缓存都留在服务端。
 */
export async function load({config}: {config: Record<string, unknown>; userId: string}) {
  const location = typeof config.location === 'string' ? config.location.trim() : '';
  if (!location) throw new CardConfigError('请先设置城市');

  try {
    return await fetchWeather(location);
  } catch (e) {
    if (e instanceof Error && e.message.includes('not found')) {
      throw new CardConfigError(`找不到这个地点：${location}`);
    }
    throw e;
  }
}
