import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowUpCircle, CheckCircle2, ChevronLeft, ChevronRight, Clock, Users } from 'lucide-react';
import { Avatar, Badge, cn } from '@/ui';
import { BrandGlyph, findBrand } from './brands';
import { isEmojiIcon, KIND_META } from './lib';
import type { CatalogItemView, CatalogKind } from './types';

export function ItemIcon({ kind, icon, slug, size = 'md', className }: { kind: CatalogKind; icon: string | null; slug?: string; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const Icon = KIND_META[kind].icon;
  // agents are plush bee mascots (see ui/mascots.ts), a touch larger than the other kinds' glyph tiles
  if (kind === 'agent') return <Avatar kind="agent" name="" src={icon} slug={slug ?? null} size={({ sm: 'md', md: 'lg', lg: 'xl' } as const)[size]} {...(className ? { className } : {})} />;
  const box = { sm: 'size-8 rounded-lg text-base', md: 'size-11 rounded-xl text-xl', lg: 'size-14 rounded-2xl text-3xl' }[size];
  const svg = { sm: '[&>svg]:size-4', md: '[&>svg]:size-6', lg: '[&>svg]:size-8' }[size];
  const brand = isEmojiIcon(icon) ? null : findBrand(icon, kind === 'app' || kind === 'provider' ? slug : null);
  if (brand) {
    return (
      <span aria-hidden className={cn('grid shrink-0 place-items-center border border-black/10 shadow-sm dark:border-white/10', box, svg, className)} style={{ backgroundColor: `#${brand.hex}` }}>
        <BrandGlyph brand={brand} />
      </span>
    );
  }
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
          Aktualizacja {item.latestVersion}
        </Badge>
      )}
      {item.installed && !item.updateAvailable && (
        <Badge tone="success">
          <CheckCircle2 className="size-3" />
          Zainstalowano
        </Badge>
      )}
      {item.installed && !item.installed.enabled && <Badge>Wyłączony</Badge>}
      {item.source === 'org' && (
        <Badge>
          <Users className="size-3" />
          Organizacja
        </Badge>
      )}
      {!item.installable && (
        <Badge>
          <Clock className="size-3" />
          Wkrótce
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
      className="group flex min-h-40 flex-col gap-3 rounded-xl border border-border bg-surface p-4 transition-colors hover:border-accent/60 hover:bg-surface-2/40 focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:outline-none"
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
      <p className="line-clamp-3 flex-1 text-sm text-muted">{item.description || 'Brak opisu.'}</p>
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
      <h2 className="text-sm font-semibold tracking-wide text-muted uppercase">{children}</h2>
      <div className="ml-auto">{action}</div>
    </div>
  );
}

/**
 * A horizontally scrolling row (the category tabs) that shows when there is more: the clipped
 * edge fades out with a chevron that scrolls it, and the selected tab is kept in view.
 */
export function ScrollFade({ children, className, watch }: { children: ReactNode; className?: string; /** re-check and reveal the selected tab when this changes */ watch?: unknown }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const scroller = useCallback(() => ref.current?.querySelector<HTMLElement>('[role=tablist]') ?? (ref.current?.firstElementChild as HTMLElement | null) ?? null, []);
  const measure = useCallback(() => {
    const el = scroller();
    if (!el) return;
    const start = el.scrollLeft > 2;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
  }, [scroller]);
  useEffect(() => {
    const el = scroller();
    if (!el) return;
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      ro?.disconnect();
    };
  }, [scroller, measure]);
  useEffect(() => {
    scroller()?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    measure();
  }, [watch, scroller, measure]);
  const nudge = (dir: 1 | -1) => scroller()?.scrollBy({ left: dir * 240, behavior: 'smooth' });
  return (
    <div ref={ref} className={cn('relative', className)}>
      {children}
      {/* pointer-only helpers: keyboard users move through the tabs with ←/→ */}
      {edges.start && (
        <div className="absolute inset-y-0 left-0 flex items-center bg-linear-to-r from-bg from-50% to-transparent pr-8">
          <button type="button" tabIndex={-1} aria-hidden onClick={() => nudge(-1)} className="grid size-7 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-fg">
            <ChevronLeft className="size-4" />
          </button>
        </div>
      )}
      {edges.end && (
        <div className="absolute inset-y-0 right-0 flex items-center bg-linear-to-l from-bg from-50% to-transparent pl-8">
          <button type="button" tabIndex={-1} aria-hidden onClick={() => nudge(1)} className="grid size-7 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-fg">
            <ChevronRight className="size-4" />
          </button>
        </div>
      )}
    </div>
  );
}
