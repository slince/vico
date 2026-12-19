import {useTranslation} from 'react-i18next';
import {ChevronRight} from 'lucide-react';

import {cardIcon} from '@/cards/icons';
import {useCardLocale} from '@/cards/runtime';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {cn} from '@/lib/utils';

import {
  MAX_AGENT_CARDS,
  resolveLocalizedText,
  type AgentCardInstance,
  type CardRegistryEntry,
} from './types';

interface CardPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 服务端注册表：当前磁盘上所有可用卡片 */
  registry: CardRegistryEntry[];
  /** 注册表是否还在加载 */
  loading: boolean;
  /** 已添加的卡片，用于展示计数与上限判断 */
  cards: AgentCardInstance[];
  /** 选中某张卡片 */
  onPick: (entry: CardRegistryEntry) => void;
}

/**
 * 「＋ 添加卡片」弹层。
 *
 * 列表来自 `/api/v1/cards/registry`（扫描 `vico/cards` 与 `~/vico/cards`），
 * 往目录里放一张新卡即可出现在这里，前端无需改代码。
 */
export function CardPickerDialog({
  open,
  onOpenChange,
  registry,
  loading,
  cards,
  onPick,
}: CardPickerDialogProps) {
  const {t} = useTranslation('agents');
  const locale = useCardLocale();
  const full = cards.length >= MAX_AGENT_CARDS;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('cards.addTitle')}</DialogTitle>
          <DialogDescription>
            {full
              ? t('cards.limit', {n: MAX_AGENT_CARDS})
              : t('cards.addDesc', {n: cards.length, max: MAX_AGENT_CARDS})}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-1">
          {loading && (
            <div className="space-y-2 py-2">
              {[0, 1].map((i) => (
                <div key={i} className="h-12 animate-pulse rounded-lg bg-muted" />
              ))}
            </div>
          )}

          {!loading && registry.length === 0 && (
            <p className="py-6 text-center text-xs text-muted-foreground">{t('cards.empty')}</p>
          )}

          {registry.map((entry) => {
            const count = cards.filter((card) => card.type === entry.id).length;
            const Icon = cardIcon(entry.icon);
            const title = resolveLocalizedText(entry.title, locale, entry.id);
            const description = resolveLocalizedText(entry.description, locale, '');
            // 没有前端入口的卡片加进去也是空壳，直接不给选
            const disabled = full || !entry.hasWeb;

            return (
              <button
                key={entry.id}
                type="button"
                disabled={disabled}
                onClick={() => onPick(entry)}
                className={cn(
                  'flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors',
                  disabled ? 'cursor-not-allowed opacity-50' : 'hover:bg-muted',
                )}
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted">
                  <Icon className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    {title}
                    {count > 0 && (
                      <span className="rounded-full bg-muted px-1.5 text-[10px] font-normal text-muted-foreground">
                        {t('cards.addedCount', {n: count})}
                      </span>
                    )}
                  </span>
                  {description && (
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      {description}
                    </span>
                  )}
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
              </button>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
