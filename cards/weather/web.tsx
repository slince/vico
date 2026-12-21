import rt from 'vico:cards-runtime';
import type {WeatherSnapshot} from 'vico:server';

/**
 * 天气卡片（前端）。
 *
 * 只依赖宿主运行时 `vico:cards-runtime`：React / UI 组件 / 取数 hook / 图标都由宿主提供，
 * 卡片自己不带任何第三方依赖，服务端编译时也只产出这几十行。
 */

const {React, cn, icon} = rt;

/** WMO weather code → 图标（按码段归类，避免维护 27 个码的映射表） */
function weatherIcon(code: number) {
  if (code === 0) return icon('sun');
  if (code <= 2) return icon('cloud-sun');
  if (code === 3) return icon('cloud');
  if (code <= 48) return icon('cloud-fog');
  if (code <= 57) return icon('cloud-drizzle');
  if (code <= 67) return icon('cloud-rain');
  if (code <= 77) return icon('cloud-snow');
  if (code <= 82) return icon('cloud-rain');
  if (code <= 86) return icon('cloud-snow');
  return icon('cloud-lightning');
}

/** 卡片文案（卡片自带多语言，不依赖宿主 i18n 词条） */
interface CardText {
  setCity: string;
  error: string;
  retry: string;
  feelsLike: (n: number) => string;
}

const TEXT: Record<string, CardText> = {
  'zh-CN': {
    setCity: '设置城市',
    error: '天气获取失败',
    retry: '重试',
    feelsLike: (n: number) => `体感 ${n}°`,
  },
  'zh-TW': {
    setCity: '設定城市',
    error: '天氣取得失敗',
    retry: '重試',
    feelsLike: (n: number) => `體感 ${n}°`,
  },
  en: {
    setCity: 'Set a city',
    error: 'Weather unavailable',
    retry: 'Retry',
    feelsLike: (n: number) => `Feels ${n}°`,
  },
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

export default function WeatherCard() {
  const text = useText();
  const {config, onConfigure} = rt.useCardConfig();
  const location = typeof config.location === 'string' ? config.location.trim() : '';
  const {data, error, needConfig, loading, refreshing, reload} = rt.useCardData<WeatherSnapshot>();

  if (!location || needConfig) {
    return (
      <button
        type="button"
        onClick={onConfigure}
        className="flex h-full w-full flex-col items-center justify-center gap-1.5 py-3 text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        {React.createElement(icon('settings-2'), {className: 'size-4'})}
        {text.setCity}
      </button>
    );
  }

  if (loading) {
    return (
      <div className="space-y-2 py-1">
        <div className="h-3 w-16 animate-pulse rounded bg-muted" />
        <div className="h-7 w-20 animate-pulse rounded bg-muted" />
        <div className="h-3 w-24 animate-pulse rounded bg-muted" />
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

  const Icon = weatherIcon(data.current.weatherCode);
  const today = data.daily[0];

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-xs text-muted-foreground">{data.location}</p>
          <p className="text-2xl font-semibold leading-8 tabular-nums">
            {Math.round(data.current.temperature)}°
          </p>
          <p className="truncate text-[11px] text-muted-foreground">
            {text.feelsLike(Math.round(data.current.feelsLike))}
          </p>
        </div>
        <Icon className="size-7 shrink-0 text-muted-foreground/70" />
      </div>

      {today && (
        <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">
          {Math.round(today.min)}° / {Math.round(today.max)}°
        </p>
      )}

      {data.daily.length > 1 && (
        <div className="mt-auto flex items-center justify-between gap-1 pt-2 text-[11px] text-muted-foreground">
          {data.daily.map((day) => {
            const DayIcon = weatherIcon(day.weatherCode);
            return (
              <div key={day.date} className="flex min-w-0 flex-col items-center gap-0.5">
                <span className="tabular-nums">{day.date.slice(5)}</span>
                <DayIcon className="size-3.5" />
                <span className="tabular-nums">
                  {Math.round(day.min)}~{Math.round(day.max)}°
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
