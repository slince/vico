import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import {useQuery} from '@tanstack/react-query';

import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import i18n, {getResolvedLanguage} from '@/i18n';
import {cn} from '@/lib/utils';

import {availableIcons, cardIcon, type LucideIcon} from './icons';

/**
 * 卡片运行时 —— 注入到 `globalThis.__VICO_CARDS_RUNTIME__`，
 * 由服务端编译出的卡片 bundle 通过 `vico:cards-runtime` 取用。
 *
 * 这样卡片只带自己的业务代码，React / UI 组件 / 请求层都由宿主提供，
 * 既避免多份 React 实例，也保证卡片样式与宿主一致。
 */

/** 卡片实例上下文：宿主为每张卡注入自己的配置与回调 */
export interface CardInstanceValue {
  cardId: string;
  /** 该卡片的实例配置（来自 `agents.card_config[].config`） */
  config: Record<string, unknown>;
  /** 打开配置弹层 */
  onConfigure: () => void;
  /** 服务端 `/data` 的缓存秒数（用作轮询间隔） */
  cacheSeconds: number;
}

export const CardInstanceContext = React.createContext<CardInstanceValue | null>(null);

function useCardInstance(): CardInstanceValue {
  const value = React.useContext(CardInstanceContext);
  if (!value) {
    throw new Error('useCardData 只能在卡片实例内使用（缺少 CardInstanceContext）');
  }
  return value;
}

/** `/cards/:id/data` 的返回体 */
interface CardDataResponse<T> {
  data?: T;
  error?: string;
  needConfig?: boolean;
}

async function requestCardData<T>(
  cardId: string,
  config: Record<string, unknown>,
): Promise<CardDataResponse<T>> {
  const query = new URLSearchParams({ config: JSON.stringify(config) });
  const res = await fetch(`/api/v1/cards/${encodeURIComponent(cardId)}/data?${query.toString()}`, {
    credentials: 'include',
  });
  const body = (await res.json().catch(() => ({}))) as CardDataResponse<T>;
  if (!res.ok) {
    return {
      error: body.error ?? `API error: ${res.status}`,
      needConfig: res.status === 409 || body.needConfig === true,
    };
  }
  return body;
}

/** 卡片取数状态 */
export interface CardDataState<T> {
  data?: T;
  error?: string;
  /** 服务端提示该卡片还没配置好（应引导用户去配置） */
  needConfig: boolean;
  loading: boolean;
  refreshing: boolean;
  reload: () => void;
}

/** 卡片取数 hook：自动轮询，配置变化即重新请求 */
export function useCardData<T>(): CardDataState<T> {
  const { cardId, config, cacheSeconds } = useCardInstance();
  const configKey = JSON.stringify(config);
  const interval = cacheSeconds > 0 ? cacheSeconds * 1000 : 60_000;

  const query = useQuery({
    queryKey: ['card-data', cardId, configKey],
    queryFn: () => requestCardData<T>(cardId, JSON.parse(configKey) as Record<string, unknown>),
    refetchInterval: interval,
    staleTime: Math.max(interval - 10_000, 5_000),
    retry: 1,
  });

  const payload = query.data as CardDataResponse<T> | undefined;
  return {
    data: payload?.data,
    error: payload?.error,
    needConfig: payload?.needConfig ?? false,
    loading: query.isPending,
    refreshing: query.isFetching,
    reload: () => void query.refetch(),
  };
}

/** 卡片内部读取自身配置 / 打开配置弹层的 hook */
export function useCardConfig() {
  const { config, onConfigure } = useCardInstance();
  return { config, onConfigure };
}

/** 当前界面语言（`zh-CN` / `zh-TW` / `en`） */
export function useCardLocale(): string {
  // 订阅 i18n 语言变化，切换语言时卡片文案一起跟着变
  const [locale, setLocale] = React.useState(getResolvedLanguage());
  React.useEffect(() => {
    const handler = () => setLocale(getResolvedLanguage());
    i18n.on('languageChanged', handler);
    return () => i18n.off('languageChanged', handler);
  }, []);
  return locale;
}

/** 卡片 bundle 可见的运行时接口 */
export interface CardRuntime {
  React: typeof React;
  jsxRuntime: typeof jsxRuntime;
  /** 类名合并工具 */
  cn: (...inputs: Parameters<typeof cn>) => string;
  ui: {
    Button: typeof Button;
    Input: typeof Input;
    Label: typeof Label;
    Textarea: typeof Textarea;
  };
  /** 常用 lucide 图标 */
  icons: Record<string, LucideIcon>;
  /** 按名字取图标（未知回落默认图标） */
  icon: (name: string | undefined) => LucideIcon;
  useCardData: typeof useCardData;
  useCardConfig: typeof useCardConfig;
  useCardLocale: typeof useCardLocale;
}

export const cardRuntime: CardRuntime = {
  React,
  jsxRuntime,
  cn,
  ui: { Button, Input, Label, Textarea },
  icons: availableIcons,
  icon: cardIcon,
  useCardData,
  useCardConfig,
  useCardLocale,
};

declare global {
  // eslint-disable-next-line no-var
  var __VICO_CARDS_RUNTIME__: CardRuntime | undefined;
}

/** 宿主启动时注入运行时（幂等，卡片 bundle 加载前必须已完成） */
export function installCardRuntime(): CardRuntime {
  globalThis.__VICO_CARDS_RUNTIME__ = cardRuntime;
  return cardRuntime;
}
