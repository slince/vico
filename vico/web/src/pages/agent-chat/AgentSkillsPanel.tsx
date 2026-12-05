import {type ReactNode, useEffect, useMemo, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {ArrowLeftRight, CheckCheck, ChevronRight, Eraser, Loader2, Puzzle, Search} from 'lucide-react';

import {api} from '@/api/client';
import {Button} from '@/components/ui/button';
import {Checkbox} from '@/components/ui/checkbox';
import {Input} from '@/components/ui/input';
import {cn} from '@/lib/utils';

interface SkillItem {
  name: string;
  description: string;
}

interface AgentSkillsPanelProps {
  agentId: string;
  agentName: string;
  /** 当前已绑定的技能名 */
  selected: string[];
  onBack: () => void;
}

/** 停止操作后自动保存的间隔 */
const AUTOSAVE_MS = 500;

/**
 * 侧边栏内的技能页 —— 与提示词页同一套形态：整块切页，不做行内展开。
 *
 * 顶部是搜索，下面是「已选 n / 总数」与全选 / 反选 / 清空三个批量快捷操作，
 * 列表勾选即改，改动去抖后一次 PUT 提交。
 */
export function AgentSkillsPanel({agentId, agentName, selected, onBack}: AgentSkillsPanelProps) {
  const {t} = useTranslation('agents');
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState<string[]>(selected);
  const [keyword, setKeyword] = useState('');
  const timerRef = useRef<number | null>(null);

  const {data: skills} = useQuery<SkillItem[]>({
    queryKey: ['skills'],
    queryFn: () => api('/skills'),
    staleTime: 60_000,
  });

  const all = useMemo(() => (skills ?? []).map((s) => s.name), [skills]);
  const baseline = useMemo(() => [...selected].sort().join('|'), [selected]);

  // 服务端绑定变化时回灌本地选择（自己保存回来的等值变化不会触发重渲染抖动）
  const lastBaselineRef = useRef(baseline);
  useEffect(() => {
    if (lastBaselineRef.current === baseline) return;
    lastBaselineRef.current = baseline;
    setPicked(selected);
  }, [baseline, selected]);

  const save = useMutation({
    mutationFn: (next: string[]) =>
      api(`/agents/${agentId}/skills`, {method: 'PUT', body: JSON.stringify({skills: next})}),
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['agent', agentId]}),
  });

  const {mutate} = save;
  const dirty = useMemo(() => [...picked].sort().join('|') !== baseline, [picked, baseline]);

  // 改动去抖后提交，连续勾选/批量操作只发一次请求
  useEffect(() => {
    if (!dirty) return;
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => mutate(picked), AUTOSAVE_MS);
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [picked, dirty, mutate]);

  // 卸载前把未提交的改动补发，避免切回设置页丢掉刚勾的技能
  const flushRef = useRef<{dirty: boolean; picked: string[]}>({dirty, picked});
  flushRef.current = {dirty, picked};
  useEffect(
    () => () => {
      const {dirty: d, picked: p} = flushRef.current;
      if (d) mutate(p);
    },
    [mutate],
  );

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return skills ?? [];
    return (skills ?? []).filter(
      (s) => s.name.toLowerCase().includes(kw) || s.description.toLowerCase().includes(kw),
    );
  }, [skills, keyword]);

  // 批量操作作用于「当前可见」的条目：搜索时只影响筛出来的那批
  const visibleNames = useMemo(() => filtered.map((s) => s.name), [filtered]);

  const pickAll = () => setPicked((prev) => Array.from(new Set([...prev, ...visibleNames])));
  const invertPick = () =>
    setPicked((prev) => {
      const set = new Set(prev);
      for (const n of visibleNames) {
        if (set.has(n)) set.delete(n);
        else set.add(n);
      }
      return Array.from(set);
    });
  const clearPick = () => {
    const scope = new Set(visibleNames);
    setPicked((prev) => prev.filter((n) => !scope.has(n)));
  };

  const toggle = (name: string) =>
    setPicked((prev) => (prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]));

  return (
    <div className="flex h-full flex-col">
      {/* 面包屑：返回 / Agent / 设置 / 技能 */}
      <div className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
        <Button variant="ghost" size="icon" className="size-7" onClick={onBack}>
          <ChevronRight size={16} className="rotate-180" />
        </Button>
        <span className="truncate text-sm">
          <span className="text-muted-foreground">{agentName}</span>
          <span className="text-muted-foreground"> / </span>
          <span className="text-muted-foreground">{t('panel.settingsTitle')}</span>
          <span className="text-muted-foreground"> / </span>
          <span className="font-medium">{t('panel.skills')}</span>
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {/* 搜索 */}
        <div className="shrink-0 border-b px-3 py-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={t('panel.searchSkills')}
              className="h-7 pl-7 text-xs"
            />
          </div>
        </div>

        {/* 批量操作 */}
        <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1">
          <BatchButton icon={<CheckCheck className="size-3.5" />} label={t('panel.selectAll')} onClick={pickAll} />
          <BatchButton
            icon={<ArrowLeftRight className="size-3.5" />}
            label={t('panel.invert')}
            onClick={invertPick}
          />
          <BatchButton icon={<Eraser className="size-3.5" />} label={t('panel.clearAll')} onClick={clearPick} />
          <span className="ml-auto shrink-0 pr-1 text-[11px] tabular-nums text-muted-foreground">
            {t('panel.selectedCount', {n: picked.length, m: all.length})}
          </span>
        </div>

        {/* 技能列表 */}
        <div className="min-h-0 flex-1 overflow-y-auto px-1 py-1">
          {filtered.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-4 text-center">
              <Puzzle className="size-5 text-muted-foreground/50" />
              <p className="mt-2 text-xs text-muted-foreground">
                {all.length === 0 ? t('skillsEmptyTitle') : t('panel.skillsNoneMatch')}
              </p>
            </div>
          ) : (
            filtered.map((s) => {
              const checked = picked.includes(s.name);
              return (
                <label
                  key={s.name}
                  className={cn(
                    'flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-black/5 dark:hover:bg-white/5',
                    checked && 'bg-black/[0.03] dark:bg-white/[0.04]',
                  )}
                >
                  <Checkbox
                    className="mt-0.5"
                    checked={checked}
                    onCheckedChange={() => toggle(s.name)}
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-medium">{s.name}</span>
                    <span className="line-clamp-2 text-[11px] text-muted-foreground">
                      {s.description}
                    </span>
                  </span>
                </label>
              );
            })
          )}
        </div>

        {/* 底部状态 */}
        <div className="flex shrink-0 items-center border-t px-3 py-1 text-[11px] text-muted-foreground">
          {save.isPending ? (
            <span className="flex items-center gap-1">
              <Loader2 className="size-3 animate-spin" />
              {t('panel.saving')}
            </span>
          ) : dirty ? (
            <span>{t('panel.unsaved')}</span>
          ) : (
            <span>{t('panel.saved')}</span>
          )}
          <span className="ml-auto">{t('panel.batchHint')}</span>
        </div>
      </div>
    </div>
  );
}

/** 批量操作小按钮：图标 + 文字，窄栏里保持一行三个 */
function BatchButton({
  icon,
  label,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-black/5 hover:text-foreground dark:hover:bg-white/5"
    >
      {icon}
      {label}
    </button>
  );
}