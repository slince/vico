import {
  Component,
  Suspense,
  createElement,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {useTranslation} from 'react-i18next';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import {CSS} from '@dnd-kit/utilities';
import {
  GripVertical,
  Maximize2,
  MoreHorizontal,
  Plus,
  RectangleHorizontal,
  Rows3,
  Settings2,
  Trash2,
} from 'lucide-react';
import {toast} from 'sonner';

import {api} from '@/api/client';
import {CardConfigDialog} from '@/cards/CardConfigDialog';
import {cardIcon} from '@/cards/icons';
import {CardSkeleton, getCardComponent} from '@/cards/loader';
import {CardInstanceContext, useCardLocale} from '@/cards/runtime';
import {useCardRegistry} from '@/cards/use-card-registry';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {cn} from '@/lib/utils';

import {CardPickerDialog} from './CardPickerDialog';
import {
  CARD_MAX_HEIGHT,
  CARD_MIN_HEIGHT,
  MAX_AGENT_CARDS,
  resolveLocalizedText,
  type AgentCardInstance,
  type CardRegistryEntry,
  type CardSize,
} from './types';

/** 两张卡列表内容是否等价（顺序 + id + 配置） */
function sameCards(a: AgentCardInstance[], b: AgentCardInstance[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 单卡报错只降级该卡，不影响整个面板 */
class CardErrorBoundary extends Component<{children: ReactNode; fallback: ReactNode}, {failed: boolean}> {
  state = {failed: false};

  static getDerivedStateFromError() {
    return {failed: true};
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** 高度夹到允许区间并取整，避免拖出离谱值 */
function clampHeight(height: number): number {
  return Math.min(CARD_MAX_HEIGHT, Math.max(CARD_MIN_HEIGHT, Math.round(height)));
}

interface SortableCardProps {
  card: AgentCardInstance;
  entry: CardRegistryEntry;
  onConfigure: () => void;
  onSizeChange: (size: CardSize) => void;
  onHeightChange: (height: number | undefined) => void;
  onRemove: () => void;
  readOnly?: boolean;
}

function SortableCard({
  card,
  entry,
  onConfigure,
  onSizeChange,
  onHeightChange,
  onRemove,
  readOnly,
}: SortableCardProps) {
  const {t} = useTranslation('agents');
  const locale = useCardLocale();
  const {attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging} =
    useSortable({id: card.id});
  const nodeRef = useRef<HTMLDivElement | null>(null);
  /** 未设置高度时跟随内容；设置后固定高度、内部滚动 */
  const [draftHeight, setDraftHeight] = useState<number | undefined>(card.height);
  const height = draftHeight;

  // 外部（回滚、切换 Agent）改了高度就同步回来
  useEffect(() => {
    setDraftHeight(card.height);
  }, [card.height]);

  /**
   * 底部横向把手拖拽改高度：拖动期间只更新本地 draft（不请求），
   * 抬手才 onHeightChange 落库，避免一次拖拽打几十个 PUT。
   */
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const node = nodeRef.current;
    if (!node) return;
    event.preventDefault();
    event.stopPropagation();
    const startY = event.clientY;
    const startHeight = node.getBoundingClientRect().height;
    let latest = clampHeight(startHeight);
    const onMove = (moveEvent: PointerEvent) => {
      latest = clampHeight(startHeight + moveEvent.clientY - startY);
      setDraftHeight(latest);
    };
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      onHeightChange(latest);
    };
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'ns-resize';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };

  // 键盘也能调：上下箭头 ±16px，保持可访问性
  const nudgeHeight = (delta: number) => {
    const base = height ?? nodeRef.current?.getBoundingClientRect().height ?? CARD_MIN_HEIGHT;
    const next = clampHeight(base + delta);
    setDraftHeight(next);
    onHeightChange(next);
  };
  const Icon = cardIcon(entry.icon);
  const title = resolveLocalizedText(entry.title, locale, entry.id);
  // 实例上的 size 优先，未覆盖则用卡片清单声明的默认宽度
  const size: CardSize = card.size ?? entry.size;

  // 组件按「卡片 id + 内容指纹」缓存，卡片代码更新后自动换新组件
  const CardBody = entry.hasWeb ? getCardComponent(entry.id, entry.version) : null;

  const instanceValue = {
    cardId: entry.id,
    config: card.config,
    onConfigure,
    cacheSeconds: entry.cache,
  };

  return (
    <div
      ref={(node) => {
        setNodeRef(node);
        nodeRef.current = node;
      }}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        // 只有用户拖过高度才固定，否则完全随内容
        height: height ? `${height}px` : undefined,
      }}
      className={cn(
        'group relative flex flex-col rounded-xl border bg-card p-2.5 transition-shadow',
        !height && 'min-h-[92px]',
        size === 'half' ? 'col-span-2 @min-[22rem]:col-span-1' : 'col-span-2',
        isDragging && 'z-10 opacity-70 shadow-lg',
      )}
    >
      <div className="mb-1 flex items-center gap-1">
        <Icon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-muted-foreground">
          {title}
        </span>
        {/* 拖拽手柄与菜单悬浮才出现，保持卡片本身干净；只读下整组隐藏 */}
        {!readOnly && (
          <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              ref={setActivatorNodeRef}
              {...attributes}
              {...listeners}
              aria-label={t('cards.reorder')}
              title={t('cards.reorder')}
              className="cursor-grab touch-none rounded p-0.5 text-muted-foreground/60 hover:text-foreground active:cursor-grabbing"
            >
              <GripVertical className="size-3.5" />
            </button>
            <CardMenu
              size={size}
              hasConfig={entry.config.length > 0}
              hasHeight={height !== undefined}
              onSizeChange={onSizeChange}
              onResetHeight={() => onHeightChange(undefined)}
              onConfigure={onConfigure}
              onRemove={onRemove}
            />
          </div>
        )}
      </div>

      {/* 设了高度后内容超出就内部滚动，卡片本身不撑高 */}
      <div className={cn('min-h-0 flex-1', height && 'overflow-y-auto overscroll-contain pe-0.5')}>
        <CardErrorBoundary
          fallback={
            <p className="py-3 text-center text-xs text-muted-foreground">{t('cards.renderFailed')}</p>
          }
        >
          {CardBody ? (
            <CardInstanceContext.Provider value={instanceValue}>
              <Suspense fallback={<CardSkeleton />}>
                {/* 卡片拿不到 props：配置与取数都走宿主 context */}
                {createElement(CardBody)}
              </Suspense>
            </CardInstanceContext.Provider>
          ) : (
            <p className="py-3 text-center text-xs text-muted-foreground">{t('cards.noWeb')}</p>
          )}
        </CardErrorBoundary>
      </div>

      {/* 底部高度把手：悬浮/聚焦才显现，与排序手柄分开避免手势抢占 */}
      {!readOnly && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={t('cards.resize')}
          tabIndex={0}
          onPointerDown={startResize}
          onKeyDown={(event) => {
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              nudgeHeight(-16);
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              nudgeHeight(16);
            }
          }}
          title={t('cards.resize')}
          className="absolute inset-x-0 bottom-0 flex h-2.5 cursor-ns-resize touch-none items-center justify-center rounded-b-xl opacity-0 transition-opacity hover:bg-muted/60 focus-visible:opacity-100 focus-visible:outline-none group-hover:opacity-100"
        >
          <span className="h-0.5 w-8 rounded-full bg-border" />
        </div>
      )}
    </div>
  );
}

function CardMenu({
  size,
  hasConfig,
  hasHeight,
  onSizeChange,
  onResetHeight,
  onConfigure,
  onRemove,
}: {
  size: CardSize;
  hasConfig: boolean;
  hasHeight: boolean;
  onSizeChange: (size: CardSize) => void;
  onResetHeight: () => void;
  onConfigure: () => void;
  onRemove: () => void;
}) {
  const {t} = useTranslation('agents');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t('cards.more')}
          title={t('cards.more')}
          className="rounded p-0.5 text-muted-foreground/60 hover:text-foreground"
        >
          <MoreHorizontal className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        {hasConfig && (
          <DropdownMenuItem onSelect={onConfigure}>
            <Settings2 className="size-4" />
            {t('cards.configure')}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
          {t('cards.size')}
        </DropdownMenuLabel>
        {/* 宽度按实例存：同一种卡片可以一张全宽、一张半宽 */}
        <DropdownMenuRadioGroup
          value={size}
          onValueChange={(next) => onSizeChange(next as CardSize)}
        >
          <DropdownMenuRadioItem value="half">
            <RectangleHorizontal className="size-4" />
            {t('cards.sizeHalf')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="full">
            <Maximize2 className="size-4" />
            {t('cards.sizeFull')}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        {hasHeight && (
          <DropdownMenuItem onSelect={onResetHeight}>
            <Rows3 className="size-4" />
            {t('cards.resetHeight')}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={onRemove}>
          <Trash2 className="size-4" />
          {t('cards.remove')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface AgentCardsSectionProps {
  agentId: string;
  /** 服务端下发的卡片列表（`agent.cards`），顺序即展示顺序 */
  initialCards: AgentCardInstance[];
  /** 只读：非归属人/非 admin，隐藏增删、配置、尺寸、排序等写入口 */
  readOnly?: boolean;
}

/**
 * Agent 首页的「自定义卡片」区。
 *
 * 卡片种类来自服务端注册表（热扫描 `vico/cards` 与 `~/vico/cards`），这里只管实例：
 * 拖拽排序、增删、配置。数据流：本地 state 做即时反馈，每次变更整体 PUT 回
 * `/agents/:id/cards`；失败回滚到上一次成功落库的列表。
 */
export function AgentCardsSection({agentId, initialCards, readOnly}: AgentCardsSectionProps) {
  const {t} = useTranslation('agents');
  const queryClient = useQueryClient();
  const registry = useCardRegistry();
  const [cards, setCards] = useState<AgentCardInstance[]>(initialCards);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [configuringId, setConfiguringId] = useState<string | null>(null);
  /** 上一次成功落库的列表，失败回滚用 */
  const lastSaved = useRef(initialCards);
  /** 有请求在飞时不被外部 props 覆盖本地乐观状态 */
  const saving = useRef(false);

  useEffect(() => {
    if (saving.current) return;
    // 父组件可能每次渲染都传新数组（如 `agent.cards ?? []`），
    // 内容相同就不改 state，避免无谓重渲染
    setCards((prev) => (sameCards(prev, initialCards) ? prev : initialCards));
    lastSaved.current = initialCards;
  }, [initialCards]);

  const mutation = useMutation({
    mutationFn: (next: AgentCardInstance[]) =>
      api(`/agents/${agentId}/cards`, {
        method: 'PUT',
        body: JSON.stringify({cards: next}),
      }),
    onMutate: () => {
      saving.current = true;
    },
    onSuccess: (_data, next) => {
      saving.current = false;
      lastSaved.current = next;
      // 同步详情缓存，切页签回来仍是新顺序
      queryClient.setQueryData(['agent', agentId], (prev: any) =>
        prev ? {...prev, cards: next} : prev,
      );
    },
    onError: (error) => {
      saving.current = false;
      setCards(lastSaved.current);
      toast.error(error instanceof Error ? error.message : t('cards.saveFailed'));
    },
  });

  const persist = (next: AgentCardInstance[]) => {
    setCards(next);
    mutation.mutate(next);
  };

  const addCard = (entry: CardRegistryEntry) => {
    if (cards.length >= MAX_AGENT_CARDS) return;
    const instance: AgentCardInstance = {
      id: crypto.randomUUID(),
      type: entry.id,
      config: entry.requiresConfig ? {} : {...entry.defaultConfig},
    };
    persist([...cards, instance]);
    setPickerOpen(false);
    // 必填配置的卡片添加后直接进配置，省一次点击
    if (entry.requiresConfig) setConfiguringId(instance.id);
  };

  const removeCard = (id: string) => {
    const previous = cards;
    persist(previous.filter((card) => card.id !== id));
    toast(t('cards.removed'), {
      action: {
        label: t('cards.undo'),
        onClick: () => persist(previous),
      },
    });
  };

  const configuringCard = configuringId ? cards.find((card) => card.id === configuringId) : undefined;
  const configuringEntry = configuringCard ? registry.byId.get(configuringCard.type) : undefined;

  const sensors = useSensors(
    useSensor(PointerSensor, {activationConstraint: {distance: 4}}),
    useSensor(KeyboardSensor, {coordinateGetter: sortableKeyboardCoordinates}),
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const {active, over} = event;
    if (!over || active.id === over.id) return;
    const from = cards.findIndex((card) => card.id === active.id);
    const to = cards.findIndex((card) => card.id === over.id);
    if (from < 0 || to < 0) return;
    persist(arrayMove(cards, from, to));
  };

  return (
    <div className="@container">
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={cards.map((card) => card.id)} strategy={rectSortingStrategy}>
          <div className="grid grid-cols-2 gap-2">
            {cards.map((card) => {
              const entry = registry.byId.get(card.type);
              // 卡片目录被删掉/改名后实例数据还在：跳过渲染，避免空壳
              if (!entry) return null;
              return (
                <SortableCard
                  key={card.id}
                  card={card}
                  entry={entry}
                  readOnly={readOnly}
                  onConfigure={() => setConfiguringId(card.id)}
                  onSizeChange={(size) =>
                    persist(cards.map((item) => (item.id === card.id ? {...item, size} : item)))
                  }
                  onHeightChange={(height) =>
                    persist(
                      cards.map((item) => {
                        if (item.id !== card.id) return item;
                        // undefined 代表回到「跟随内容」，要把字段真正删掉
                        if (height === undefined) {
                          const {height: _drop, ...rest} = item;
                          return rest;
                        }
                        return {...item, height};
                      }),
                    )
                  }
                  onRemove={() => removeCard(card.id)}
                />
              );
            })}

            {/* 虚线「＋」卡：与手机桌面添加 widget 的习惯一致；只读下隐藏 */}
            {!readOnly && (
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className={cn(
                  'flex min-h-[64px] flex-col items-center justify-center gap-1 rounded-xl border border-dashed text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:bg-muted/50 hover:text-foreground',
                  'col-span-2 @min-[22rem]:col-span-1',
                )}
              >
                <Plus className="size-4" />
                {t('cards.add')}
              </button>
            )}
          </div>
        </SortableContext>
      </DndContext>

      <CardPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        registry={registry.cards}
        loading={registry.loading}
        cards={cards}
        onPick={addCard}
      />

      {configuringCard && configuringEntry && (
        <CardConfigDialog
          entry={configuringEntry}
          config={configuringCard.config}
          onSubmit={(config) => {
            persist(
              cards.map((card) => (card.id === configuringCard.id ? {...card, config} : card)),
            );
            setConfiguringId(null);
          }}
          onCancel={() => setConfiguringId(null)}
        />
      )}
    </div>
  );
}
