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

interface SortableCardProps {
  card: AgentCardInstance;
  entry: CardRegistryEntry;
  onConfigure: () => void;
  onSizeChange: (size: CardSize) => void;
  onRemove: () => void;
}

function SortableCard({card, entry, onConfigure, onSizeChange, onRemove}: SortableCardProps) {
  const {t} = useTranslation('agents');
  const locale = useCardLocale();
  const {attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging} =
    useSortable({id: card.id});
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
      ref={setNodeRef}
      style={{transform: CSS.Transform.toString(transform), transition}}
      className={cn(
        'group relative flex min-h-[92px] flex-col rounded-xl border bg-card p-2.5 transition-shadow',
        size === 'half' ? 'col-span-2 @min-[22rem]:col-span-1' : 'col-span-2',
        isDragging && 'z-10 opacity-70 shadow-lg',
      )}
    >
      <div className="mb-1 flex items-center gap-1">
        <Icon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-muted-foreground">
          {title}
        </span>
        {/* 拖拽手柄与菜单悬浮才出现，保持卡片本身干净 */}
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
            onSizeChange={onSizeChange}
            onConfigure={onConfigure}
            onRemove={onRemove}
          />
        </div>
      </div>

      <div className="min-h-0 flex-1">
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
    </div>
  );
}

function CardMenu({
  size,
  hasConfig,
  onSizeChange,
  onConfigure,
  onRemove,
}: {
  size: CardSize;
  hasConfig: boolean;
  onSizeChange: (size: CardSize) => void;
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
}

/**
 * Agent 首页的「自定义卡片」区。
 *
 * 卡片种类来自服务端注册表（热扫描 `vico/cards` 与 `~/vico/cards`），这里只管实例：
 * 拖拽排序、增删、配置。数据流：本地 state 做即时反馈，每次变更整体 PUT 回
 * `/agents/:id/cards`；失败回滚到上一次成功落库的列表。
 */
export function AgentCardsSection({agentId, initialCards}: AgentCardsSectionProps) {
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
                  onConfigure={() => setConfiguringId(card.id)}
                  onSizeChange={(size) =>
                    persist(cards.map((item) => (item.id === card.id ? {...item, size} : item)))
                  }
                  onRemove={() => removeCard(card.id)}
                />
              );
            })}

            {/* 虚线「＋」卡：与手机桌面添加 widget 的习惯一致 */}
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
