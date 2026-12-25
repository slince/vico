// 1. Third-party
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { MessageSquare, Bot, Puzzle, Database, RefreshCw } from 'lucide-react';

// 2. API / Hooks / Utils
import { api } from '@/api/client';

// 3. Sub-components
import { StatCard } from './dashboard/StatCard';
import { RecentThreads } from './dashboard/RecentThreads';
import { DashboardSkeleton } from './dashboard/DashboardSkeleton';

// 4. UI components
import { Button } from '@/components/ui/button';

// 5. Types
import type { DashboardStats, StatCardConfig } from './dashboard/types';

/**
 * 仪表盘页面组件
 *
 * 展示系统概览数据：
 * - 4 张核心统计卡片（对话数、Agent、Skill、知识库）
 * - 最近对话列表
 *
 * 数据通过 TanStack Query 的 useQuery 获取，每 30 秒自动刷新。
 * 加载时展示骨架屏，失败时展示错误提示与重试按钮，空数据由子组件给出友好提示。
 *
 * @returns 仪表盘页面 JSX 元素
 */
export default function Dashboard() {
  const { t } = useTranslation('dashboard');

  const { data, isLoading, isError, refetch, isFetching } = useQuery<DashboardStats>({
    queryKey: ['dashboard'],
    queryFn: () => api('/dashboard/stats'),
    refetchInterval: 30_000,
  });

  /**
   * 统计卡片配置。
   *
   * 图标配色统一用「语义色 + 低透明度底色」：深色主题下不再是发白的固定浅色块。
   */
  const statCards: StatCardConfig[] = useMemo(() => [
    {
      label: t('totalThreads'),
      getValue: (s) => s.totalThreads.toLocaleString(),
      icon: MessageSquare,
      iconColor: 'text-blue-600 bg-blue-500/10 dark:text-blue-400',
    },
    {
      label: t('agentStatus'),
      getValue: (s) => `${s.activeAgents}/${s.totalAgents}`,
      icon: Bot,
      iconColor: 'text-green-600 bg-green-500/10 dark:text-green-400',
    },
    {
      label: t('installedSkills'),
      getValue: (s) => String(s.installedSkills),
      icon: Puzzle,
      iconColor: 'text-purple-600 bg-purple-500/10 dark:text-purple-400',
    },
    {
      label: t('knowledgeBases'),
      getValue: (s) => String(s.totalKnowledgeBases),
      icon: Database,
      iconColor: 'text-indigo-600 bg-indigo-500/10 dark:text-indigo-400',
    },
  ], [t]);

  if (isLoading) {
    return <DashboardSkeleton />;
  }

  // 加载失败：明确提示 + 重试入口（原先只有一行灰字，且和「无数据」混在一起）
  if (isError || !data) {
    return (
      <div className="space-y-6">
        <h2 className="text-2xl font-bold tracking-tight">{t('title')}</h2>
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed py-16 text-muted-foreground">
          <p className="text-sm">{t('loadError')}</p>
          <Button variant="outline" size="sm" onClick={() => void refetch()} disabled={isFetching}>
            <RefreshCw size={14} className={isFetching ? 'mr-1.5 animate-spin' : 'mr-1.5'} />
            {t('retry')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-bold tracking-tight">{t('title')}</h2>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {statCards.map(({ label, getValue, icon: Icon, iconColor }) => (
          <StatCard
            key={label}
            label={label}
            value={getValue(data)}
            icon={Icon}
            iconColor={iconColor}
          />
        ))}
      </div>

      <RecentThreads threads={data.recentThreads} />
    </div>
  );
}
