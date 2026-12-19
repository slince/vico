/**
 * 天气查询（open-meteo，无需 API key）。
 *
 * 同时服务两处：
 * - Agent 工具 `get-weather`（只要当前实况，见 `agent/tools/weather-tool.ts`）
 * - 卡片 `vico/cards/weather`（经 `GET /api/v1/cards/weather/data` → 卡片 server.ts → 本模块）
 *
 * 结果做短 TTL 内存缓存：卡片可能被多个 Agent / 多个面板同时轮询，
 * 没必要每次都打第三方。
 */

import {pinyin} from 'pinyin-pro';

const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';

/** 天气快照缓存时长 */
const CACHE_TTL_MS = 10 * 60 * 1000;
/** 缓存条目上限，避免长时间运行后 Map 无限增长 */
const CACHE_MAX_ENTRIES = 100;

export interface WeatherCurrent {
  temperature: number;
  feelsLike: number;
  humidity: number;
  windSpeed: number;
  windGust: number;
  weatherCode: number;
  conditions: string;
}

export interface WeatherDaily {
  date: string;
  max: number;
  min: number;
  weatherCode: number;
  conditions: string;
}

export interface WeatherSnapshot {
  /** 展示用地点名（第三方返回的规范名） */
  location: string;
  latitude: number;
  longitude: number;
  current: WeatherCurrent;
  daily: WeatherDaily[];
}

interface GeocodingResponse {
  results?: {
    latitude: number;
    longitude: number;
    name: string;
  }[];
}

interface ForecastResponse {
  current?: {
    temperature_2m: number;
    apparent_temperature: number;
    relative_humidity_2m: number;
    wind_speed_10m: number;
    wind_gusts_10m: number;
    weather_code: number;
  };
  daily?: {
    time: string[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    weather_code: number[];
  };
}

const cache = new Map<string, { at: number; value: WeatherSnapshot }>();

/** 地点名归一化，作为缓存 key（大小写、首尾空白不敏感） */
function cacheKey(location: string): string {
  return location.trim().toLowerCase();
}

function readCache(key: string): WeatherSnapshot | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return undefined;
  }
  return hit.value;
}

function writeCache(key: string, value: WeatherSnapshot): void {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    // 简单淘汰：删最早插入的一条（Map 保持插入顺序）
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), value });
}

/**
 * 把用户输入的地名转成 open-meteo 能检索的形式。
 *
 * 该接口的中文地名索引不全（「南京」查不到），把中文转成无空格拼音
 * 再查；返回结果用 `language=zh` 拿回中文名，展示仍是「南京」。
 */
function toQueryName(location: string): string {
  if (!/[\u4e00-\u9fa5]/.test(location)) return location;
  return pinyin(location, { toneType: 'none', type: 'array' }).join('');
}

/**
 * 查询某城市的天气快照（实况 + 3 天预报）。
 *
 * @throws 地点查不到时抛 `Location '<x>' not found`；上游异常原样抛出
 */
export async function fetchWeather(location: string): Promise<WeatherSnapshot> {
  const key = cacheKey(location);
  const cached = readCache(key);
  if (cached) return cached;

  const geocodingUrl = `${GEOCODING_URL}?name=${encodeURIComponent(toQueryName(location))}&count=1&language=zh`;
  const geocodingRes = await fetch(geocodingUrl);
  if (!geocodingRes.ok) {
    throw new Error(`Geocoding failed (${geocodingRes.status})`);
  }
  const geocodingData = (await geocodingRes.json()) as GeocodingResponse;
  const place = geocodingData.results?.[0];
  if (!place) throw new Error(`Location '${location}' not found`);

  const forecastUrl =
    `${FORECAST_URL}?latitude=${place.latitude}&longitude=${place.longitude}` +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,weather_code' +
    '&daily=temperature_2m_max,temperature_2m_min,weather_code&forecast_days=3&timezone=auto';
  const forecastRes = await fetch(forecastUrl);
  if (!forecastRes.ok) {
    throw new Error(`Forecast failed (${forecastRes.status})`);
  }
  const data = (await forecastRes.json()) as ForecastResponse;
  if (!data.current) throw new Error('Forecast payload missing current');

  const snapshot: WeatherSnapshot = {
    location: place.name,
    latitude: place.latitude,
    longitude: place.longitude,
    current: {
      temperature: data.current.temperature_2m,
      feelsLike: data.current.apparent_temperature,
      humidity: data.current.relative_humidity_2m,
      windSpeed: data.current.wind_speed_10m,
      windGust: data.current.wind_gusts_10m,
      weatherCode: data.current.weather_code,
      conditions: getWeatherCondition(data.current.weather_code),
    },
    daily: (data.daily?.time ?? []).map((date, i) => ({
      date,
      max: data.daily!.temperature_2m_max[i],
      min: data.daily!.temperature_2m_min[i],
      weatherCode: data.daily!.weather_code[i],
      conditions: getWeatherCondition(data.daily!.weather_code[i]),
    })),
  };

  writeCache(key, snapshot);
  return snapshot;
}

/** WMO weather code → 英文描述（Agent 工具输出与卡片共用） */
export function getWeatherCondition(code: number): string {
  const conditions: Record<number, string> = {
    0: 'Clear sky',
    1: 'Mainly clear',
    2: 'Partly cloudy',
    3: 'Overcast',
    45: 'Foggy',
    48: 'Depositing rime fog',
    51: 'Light drizzle',
    53: 'Moderate drizzle',
    55: 'Dense drizzle',
    56: 'Light freezing drizzle',
    57: 'Dense freezing drizzle',
    61: 'Slight rain',
    63: 'Moderate rain',
    65: 'Heavy rain',
    66: 'Light freezing rain',
    67: 'Heavy freezing rain',
    71: 'Slight snow fall',
    73: 'Moderate snow fall',
    75: 'Heavy snow fall',
    77: 'Snow grains',
    80: 'Slight rain showers',
    81: 'Moderate rain showers',
    82: 'Violent rain showers',
    85: 'Slight snow showers',
    86: 'Heavy snow showers',
    95: 'Thunderstorm',
    96: 'Thunderstorm with slight hail',
    99: 'Thunderstorm with heavy hail',
  };
  return conditions[code] || 'Unknown';
}
