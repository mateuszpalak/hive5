import { Link } from '@tanstack/react-router';
import { ArrowUpCircle, CheckCircle2, Clock, Users } from 'lucide-react';
import { Avatar, Badge, cn } from '@/ui';
import { BrandTile, findItemBrand } from './brands';
import { isEmojiIcon, KIND_META } from './lib';
import type { CatalogItemView, CatalogKind } from './types';
import { marketplaceMessages } from './messages';

const { t } = marketplaceMessages;

export function ItemIcon({ kind, icon, slug, size = 'md', className }: { kind: CatalogKind; icon: string | null; slug?: string; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const Icon = KIND_META[kind].icon;
  // agents are plush bee mascots (see ui/mascots.ts), a touch larger than the other kinds' glyph tiles
  if (kind === 'agent') return <Avatar kind="agent" name="" src={icon} slug={slug ?? null} size={({ sm: 'md', md: 'lg', lg: 'xl' } as const)[size]} {...(className ? { className } : {})} />;
  const brand = findItemBrand(kind, slug, icon);
  if (brand) return <BrandTile brand={brand} size={size} {...(className ? { className } : {})} />;
  const box = { sm: 'size-8 rounded-lg text-base', md: 'size-11 rounded-xl text-xl', lg: 'size-14 rounded-2xl text-3xl' }[size];
  const svg = { sm: '[&>svg]:size-4', md: '[&>svg]:size-6', lg: '[&>svg]:size-8' }[size];
  return (
    <span aria-hidden className={cn('grid shrink-0 place-items-center border border-border bg-surface-2 text-muted', box, svg, className)}>
      {isEmojiIcon(icon) ? <span className="leading-none">{icon}</span> : <Icon />}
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

/** Status badges shared by the card and the detail header. */
export function ItemBadges({ item }: { item: Pick<CatalogItemView, 'installed' | 'updateAvailable' | 'source' | 'installable' | 'latestVersion'> }) {
  return (
    <>
      {item.updateAvailable && (
        <Badge tone="warning">
          <ArrowUpCircle className="size-3" />
          {t('update')} {item.latestVersion}
        </Badge>
      )}
      {item.installed && !item.updateAvailable && (
        <Badge tone="success">
          <CheckCircle2 className="size-3" />
          {t('installed2')}
        </Badge>
      )}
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

export function ItemCard({ item, showKind }: { item: CatalogItemView; showKind?: boolean }) {
  return (
    <Link
      to="/marketplace/item/$kind/$slug"
      params={{ kind: item.kind, slug: item.slug }}
      className="group flex min-h-40 flex-col gap-3 rounded-xl border border-border-faint bg-surface p-4 transition-colors hover:border-border hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:outline-none"
    >
      <div className="flex items-start gap-3">
        <ItemIcon kind={item.kind} icon={item.icon} slug={item.slug} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-semibold group-hover:text-fg">{item.name}</h3>
          <p className="truncate font-mono text-xs text-subtle">
            {item.slug}@{item.latestVersion}
          </p>
        </div>
      </div>
      <p className="line-clamp-3 flex-1 text-sm text-muted">{item.description || t('noDescription')}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        {showKind && <KindBadge kind={item.kind} />}
        <ItemBadges item={item} />
        <span className="ml-auto truncate text-xs text-subtle">{item.author}</span>
      </div>
    </Link>
  );
}

export function SectionTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mb-3 flex items-center gap-2">
      {/* sentence case like every section heading (D68, D69), never uppercase */}
      <h2 className="text-sm font-semibold">{children}</h2>
      <div className="ml-auto">{action}</div>
    </div>
  );
}
