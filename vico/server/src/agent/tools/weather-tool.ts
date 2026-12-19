import {z} from 'zod';
import {createTool} from '@vico/tool';
import {fetchWeather} from '../../services/weather.js';

export const weatherTool = createTool({
  name: 'get-weather',
  description: 'Get current weather for a location',
  policy: "auto",
  kind: "readonly",
  inputSchema: z.object({
    location: z.string().describe('City name'),
  }),
  outputSchema: z.object({
    temperature: z.number(),
    feelsLike: z.number(),
    humidity: z.number(),
    windSpeed: z.number(),
    windGust: z.number(),
    conditions: z.string(),
    location: z.string(),
  }),
  execute: async (args) => {
    // 与首页天气卡片共用同一份查询与缓存，工具侧只取实况字段
    const {current, location} = await fetchWeather(args.location);
    return {
      temperature: current.temperature,
      feelsLike: current.feelsLike,
      humidity: current.humidity,
      windSpeed: current.windSpeed,
      windGust: current.windGust,
      conditions: current.conditions,
      location,
    };
  },
});
