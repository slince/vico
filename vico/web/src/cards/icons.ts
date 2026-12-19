import type {ComponentType} from 'react';
import {
  BookOpen,
  Calendar,
  CalendarClock,
  CheckSquare,
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Cloudy,
  Flame,
  Gauge,
  LineChart,
  ListTodo,
  Music,
  Newspaper,
  RefreshCw,
  Settings2,
  Sparkles,
  SquareDashed,
  Sun,
  TrendingDown,
  TrendingUp,
  type LucideIcon,
} from 'lucide-react';

/**
 * 卡片可用图标（`card.json` 的 `icon` 字段）。
 *
 * 不动态 `import()` 整个 lucide（会把所有图标打进宿主包），
 * 只维护这张常用表；未知名字回落到 `SquareDashed`。
 */
const ICONS: Record<string, LucideIcon> = {
  'book-open': BookOpen,
  calendar: Calendar,
  'calendar-clock': CalendarClock,
  'check-square': CheckSquare,
  cloud: Cloud,
  'cloud-drizzle': CloudDrizzle,
  'cloud-fog': CloudFog,
  'cloud-lightning': CloudLightning,
  'cloud-rain': CloudRain,
  'cloud-snow': CloudSnow,
  'cloud-sun': CloudSun,
  cloudy: Cloudy,
  flame: Flame,
  gauge: Gauge,
  'line-chart': LineChart,
  'list-todo': ListTodo,
  music: Music,
  newspaper: Newspaper,
  'refresh-cw': RefreshCw,
  'settings-2': Settings2,
  sparkles: Sparkles,
  'square-dashed': SquareDashed,
  sun: Sun,
  'trending-down': TrendingDown,
  'trending-up': TrendingUp,
};

/** 按名字取图标组件，未知回落默认图标 */
export function cardIcon(name: string | undefined): LucideIcon {
  return (name && ICONS[name]) || SquareDashed;
}

/** 供卡片内部使用的图标集合（避免卡片自己引 lucide） */
export const availableIcons: Record<string, LucideIcon> = ICONS;

export type {LucideIcon};
export type {ComponentType};
