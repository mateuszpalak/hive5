import { Check, ChevronDown } from 'lucide-react';
import { Menu, cn, type MenuItem } from '@/ui';
import { ITEM_ICON_KEYS, isItemIconKey, itemIconGlyph, itemIconLabel } from './item-icons';
import { KIND_META } from './lib';
import type { CatalogKind } from './types';
import { itemFormMessages } from './item-form.messages';

export interface IconPickerProps {
  id?: string;
  kind: CatalogKind;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}

export function IconPicker({ id, kind, value, onChange, disabled }: IconPickerProps) {
  const { t } = itemFormMessages.useT();
  const picked = isItemIconKey(value) ? value : null;
  const Glyph = itemIconGlyph(picked) ?? KIND_META[kind].icon;
  const name = picked ? itemIconLabel(picked) : t('kindIcon');
  const mark = (on: boolean) => (on ? <Check className="size-3.5 text-ink" aria-hidden /> : undefined);
  const KindGlyph = KIND_META[kind].icon;
  const items: MenuItem[] = [
    { label: t('kindIcon'), icon: <KindGlyph strokeWidth={1.7} />, hint: mark(!picked), onSelect: () => onChange('') },
    { type: 'separator' },
    ...ITEM_ICON_KEYS.map((key): MenuItem => {
      const G = itemIconGlyph(key)!;
      return { label: itemIconLabel(key), icon: <G strokeWidth={1.7} />, hint: mark(picked === key), onSelect: () => onChange(key) };
    }),
  ];
  return (
    <Menu
      items={items}
      className="max-h-80 overflow-y-auto"
      trigger={(p) => (
        <button
          {...p}
          ref={p.ref}
          id={id}
          type="button"
          disabled={disabled}
          aria-label={t('iconPicker', { name })}
          className={cn(
            'flex h-control-md w-full min-w-0 items-center gap-2 rounded-sm border border-line-strong bg-panel px-2.5 text-left text-sm text-ink transition-colors hover:border-muted focus-visible:border-honey focus-visible:shadow-ring-honey focus-visible:outline-none disabled:opacity-55',
          )}
        >
          <Glyph className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
          <span className="min-w-0 flex-1 truncate">{name}</span>
          <ChevronDown className="size-3.5 shrink-0 text-subtle" aria-hidden />
        </button>
      )}
    />
  );
}
