import {useMemo, useState} from 'react';
import {useTranslation} from 'react-i18next';

import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {useCardLocale} from '@/cards/runtime';
import {
  resolveLocalizedText,
  type CardConfigField,
  type CardRegistryEntry,
} from '@/pages/agent-chat/cards/types';

/**
 * 通用卡片配置弹层 —— 表单完全由 `card.json` 的 `config` 声明生成。
 *
 * 卡片不再各写一份配置表单：新增卡片只要声明字段，宿主这边零改动。
 */

/** 控件初值：数组用可读文本，其余用字符串 */
function initialDraft(field: CardConfigField, config: Record<string, unknown>): string {
  const value = config[field.key];
  if (field.type === 'list') {
    if (Array.isArray(value)) return value.filter((item) => typeof item === 'string').join(', ');
    return typeof value === 'string' ? value : '';
  }
  if (value === undefined || value === null) return '';
  return String(value);
}

/** 提交时把控件值转成配置值 */
function toConfigValue(field: CardConfigField, draft: string): unknown {
  if (field.type === 'list') {
    return Array.from(
      new Set(
        draft
          .split(/[\s,，、]+/)
          .map((item) => item.trim())
          .filter(Boolean),
      ),
    );
  }
  if (field.type === 'number') {
    const trimmed = draft.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return draft.trim();
}

interface CardConfigDialogProps {
  entry: CardRegistryEntry;
  config: Record<string, unknown>;
  onSubmit: (config: Record<string, unknown>) => void;
  onCancel: () => void;
}

export function CardConfigDialog({ entry, config, onSubmit, onCancel }: CardConfigDialogProps) {
  const { t } = useTranslation('agents');
  const locale = useCardLocale();
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(entry.config.map((field) => [field.key, initialDraft(field, config)])),
  );

  const missing = useMemo(
    () => entry.config.filter((field) => field.required && !draft[field.key]?.trim()),
    [entry.config, draft],
  );

  const submit = () => {
    if (missing.length > 0) return;
    const next: Record<string, unknown> = { ...entry.defaultConfig };
    for (const field of entry.config) {
      const value = toConfigValue(field, draft[field.key] ?? '');
      if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) {
        delete next[field.key];
        continue;
      }
      next[field.key] = value;
    }
    onSubmit(next);
  };

  return (
    <Dialog open onOpenChange={(next) => !next && onCancel()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {resolveLocalizedText(entry.title, locale, entry.id)}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {entry.config.length === 0 && (
            <p className="text-xs text-muted-foreground">{t('cards.noConfig')}</p>
          )}

          {entry.config.map((field) => {
            const id = `card-config-${entry.id}-${field.key}`;
            const label = resolveLocalizedText(field.label, locale, field.key);
            const hint = resolveLocalizedText(field.hint, locale, '');
            const value = draft[field.key] ?? '';
            const setValue = (next: string) =>
              setDraft((prev) => ({ ...prev, [field.key]: next }));

            return (
              <div key={field.key} className="space-y-1.5">
                <Label htmlFor={id}>
                  {label}
                  {field.required && <span className="ml-0.5 text-destructive">*</span>}
                </Label>

                {field.type === 'select' ? (
                  <select
                    id={id}
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    <option value="">--</option>
                    {(field.options ?? []).map((option) => (
                      <option key={option.value} value={option.value}>
                        {resolveLocalizedText(option.label, locale, option.value)}
                      </option>
                    ))}
                  </select>
                ) : field.type === 'text' || field.type === 'list' ? (
                  <Textarea
                    id={id}
                    autoFocus
                    rows={3}
                    value={value}
                    placeholder={field.placeholder}
                    onChange={(event) => setValue(event.target.value)}
                    className="max-h-32 resize-none"
                  />
                ) : (
                  <Input
                    id={id}
                    autoFocus
                    type={field.type === 'number' ? 'number' : 'text'}
                    inputMode={field.type === 'number' ? 'decimal' : undefined}
                    min={field.min}
                    max={field.max}
                    value={value}
                    placeholder={field.placeholder}
                    onChange={(event) => setValue(event.target.value)}
                  />
                )}

                {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
              </div>
            );
          })}

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onCancel}>
              {t('common:cancel')}
            </Button>
            <Button disabled={missing.length > 0} onClick={submit}>
              {t('common:save')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
