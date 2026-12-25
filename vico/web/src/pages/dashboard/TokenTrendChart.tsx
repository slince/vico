import { useTranslation } from 'react-i18next';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';

/** 单日 Token 消耗点（当前页面未使用该组件，待后端接入用量统计后再启用） */
export interface TokenTrendPoint {
  /** 日期，形如 2026-12-25 */
  day: string;
  /** 当日消耗 Token 总数 */
  total: number;
}

/**
 * Token 消耗趋势简易柱状图子组件
 *
 * 使用纯 CSS 柱形图展示近 30 天 Token 消耗趋势。
 * 每根柱子的高度相对于最大值按比例缩放，最小高度 2% 以保证可见性。
 * 空数据时展示友好提示。
 *
 * @param props - 组件属性
 * @param props.data - token 趋势数据数组
 * @returns 趋势图表 JSX 元素
 */
export function TokenTrendChart({ data }: { data: TokenTrendPoint[] }) {
  const { t } = useTranslation('dashboard');
  const max = Math.max(...data.map((d) => d.total), 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('tokenTrendTitle')}</CardTitle>
      </CardHeader>
      <CardContent>
        {data.length > 0 ? (
          <div className="flex items-end gap-1 h-32">
            {data.map((d, i) => {
              const height = max > 0 ? Math.max((d.total / max) * 100, 2) : 0;
              return (
                <div key={i} className="flex-1 flex flex-col items-center gap-1">
                  <div
                    className="w-full bg-primary/20 hover:bg-primary/40 rounded-t transition-colors"
                    style={{ height: `${height}%` }}
                    title={`${d.day}: ${d.total.toLocaleString()} tokens`}
                  />
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground py-6 text-center">
            {t('noTokenData')}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
