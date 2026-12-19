import {useMemo} from 'react';
import {useQuery} from '@tanstack/react-query';

import {api} from '@/api/client';

import type {CardRegistryEntry, CardRegistryResponse} from '@/pages/agent-chat/cards/types';

/**
 * 卡片注册表查询。
 *
 * 服务端每次请求都重新扫 `vico/cards` 与 `~/vico/cards`，所以新增卡片后
 * 刷新页面即可；这里只需一个短 staleTime 的缓存避免同一屏多次请求。
 */
export function useCardRegistry() {
  const query = useQuery<CardRegistryResponse>({
    queryKey: ['card-registry'],
    queryFn: () => api('/cards/registry'),
    staleTime: 30_000,
    retry: 1,
  });

  const byId = useMemo(() => {
    const map = new Map<string, CardRegistryEntry>();
    for (const card of query.data?.cards ?? []) map.set(card.id, card);
    return map;
  }, [query.data]);

  return {
    cards: query.data?.cards ?? [],
    errors: query.data?.errors ?? [],
    byId,
    loading: query.isPending,
    reload: () => void query.refetch(),
  };
}
