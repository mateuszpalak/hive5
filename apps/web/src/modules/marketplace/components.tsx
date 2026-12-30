import { Clock, Users } from 'lucide-react';
import { Avatar, Badge, cn } from '@/ui';
import { BrandTile, findItemBrand } from './brands';
import { isEmojiIcon, KIND_META } from './lib';
import { isItemIconKey, itemIconGlyph } from './item-icons';
import type { CatalogItemView, CatalogKind } from './types';
import { marketplaceMessages } from './messages';

const { t } = marketplaceMessages;

export function ItemIcon({ kind, icon, slug, size = 'md', className }: { kind: CatalogKind; icon: string | null; slug?: string; size?: 'xs' | 'sm' | 'md' | 'lg'; className?: string }) {
  const Icon = itemIconGlyph(icon) ?? KIND_META[kind].icon;
  const src = isEmojiIcon(icon) || isItemIconKey(icon) ? null : icon;
  if (kind === 'agent') return <Avatar kind="agent" name="" src={src} slug={slug ?? null} size={({ xs: 'sm', sm: 'md', md: 'lg', lg: 'xl' } as const)[size]} {...(className ? { className } : {})} />;
  const pickedByPerson = isItemIconKey(icon) && kind !== 'app' && kind !== 'provider';
  const brand = pickedByPerson ? null : findItemBrand(kind, slug, src);
  if (brand) return <BrandTile brand={brand} size={size} {...(className ? { className } : {})} />;
  const box = {
    xs: 'size-6 rounded-sm [&>svg]:size-3.5',
    sm: 'size-8 rounded-md [&>svg]:size-4',
    md: 'size-10 rounded-lg [&>svg]:size-5',
    lg: 'size-14 rounded-2xl border border-line-strong bg-panel text-ink [&>svg]:size-6',
  }[size];
  return (
    <span aria-hidden className={cn('grid shrink-0 place-items-center bg-raised text-muted', box, className)}>
      <Icon strokeWidth={1.7} />
    </span>
  );
}

export function KindBadge({ kind }: { kind: CatalogKind }) {
  const Icon = KIND_META[kind].icon;
  return (
    <Badge>
      <Icon className="size-3" />
      {KIND_META[kind].label}
    </Badge>
  );
}

export function ItemBadges({ item }: { item: Pick<CatalogItemView, 'installed' | 'updateAvailable' | 'source' | 'installable' | 'latestVersion'> }) {
  return (
    <>
      {item.updateAvailable && (
        <Badge tone="working">
          {t('update')} {item.latestVersion}
        </Badge>
      )}
      {item.installed && <Badge tone="success">{t('installed2')}</Badge>}
      {item.installed && !item.installed.enabled && <Badge>{t('off')}</Badge>}
      {item.source === 'org' && (
        <Badge>
          <Users className="size-3" />
          {t('organization2')}
        </Badge>
      )}
      {!item.installable && (
        <Badge>
          <Clock className="size-3" />
          {t('comingSoon')}
        </Badge>
      )}
    </>
  );
}

export function SectionTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mb-3 flex items-center gap-2">
      <h2 className="text-sm font-semibold">{children}</h2>
      <div className="ml-auto">{action}</div>
    </div>
  );
}
