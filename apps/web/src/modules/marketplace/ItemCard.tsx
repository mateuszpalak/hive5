import { useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowUpCircle, Check, Download } from 'lucide-react';
import { Badge, Button, cn } from '@/ui';
import { ItemIcon } from './components';
import { InstallDialog } from './InstallDialog';
import { KIND_META } from './lib';
import { canInstallMarketplaceItem, canUpdateInstallation, useMarketplaceActor } from './permissions';
import type { CatalogItemView } from './types';
import { browseMessages } from './browse.messages';
import { marketplaceMessages } from './messages';

const OWN_PUBLISHER = 'Hive5';

function publisherOf(item: CatalogItemView): string | null {
  if (item.source !== 'org') return item.author === OWN_PUBLISHER ? null : item.author;
  const organization = marketplaceMessages.t('organization2');
  return item.author && item.author !== OWN_PUBLISHER ? `${organization} · ${item.author}` : organization;
}

function QuietState({ children }: { children: ReactNode }) {
  return <span className="inline-flex h-control-sm items-center gap-1 text-xs whitespace-nowrap text-subtle [&>svg]:size-3.5">{children}</span>;
}

function CardAction({ item, onInstall, onUpdate }: { item: CatalogItemView; onInstall: () => void; onUpdate: () => void }) {
  const { t } = browseMessages.useT();
  const actor = useMarketplaceActor();
  const canInstall = canInstallMarketplaceItem(actor.role, item);
  if (item.installed && item.updateAvailable && canUpdateInstallation(actor, item.installed))
    return (
      <Button size="sm" variant="secondary" icon={<ArrowUpCircle className="size-3.5" />} onClick={onUpdate}>
        {t('updateTo', { version: item.latestVersion })}
      </Button>
    );
  if (item.installed && item.updateAvailable) return <Badge tone="warning">{t('updateTo', { version: item.latestVersion })}</Badge>;
  if (item.installed)
    return (
      <QuietState>
        <Check aria-hidden />
        {item.installed.enabled ? t('installed') : t('installedOff')}
      </QuietState>
    );
  if (!item.installable) return <QuietState>{marketplaceMessages.t('comingSoon')}</QuietState>;
  if (!canInstall) return <QuietState>{t('adminsInstall')}</QuietState>;
  return (
    <Button size="sm" variant="secondary" icon={<Download className="size-3.5" />} onClick={onInstall}>
      {t('install')}
    </Button>
  );
}

const CARD = 'group relative flex flex-col gap-2.5 rounded-xl border border-line bg-panel p-4 transition-colors focus-within:border-line-strong hover:border-line-strong hover:bg-selected';
const ROW_ON_PHONE =
  'max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-x-3 max-sm:gap-y-0.5 max-sm:rounded-none max-sm:border-x-0 max-sm:border-t-0 max-sm:border-line max-sm:last:border-b-0 max-sm:px-3 max-sm:py-2';

export function ItemCard({ item, showKind, rowOnPhone = false }: { item: CatalogItemView; showKind?: boolean; rowOnPhone?: boolean }) {
  const { t } = browseMessages.useT();
  const [dialog, setDialog] = useState<null | 'install' | 'update'>(null);
  const byline = [showKind && KIND_META[item.kind].label, publisherOf(item), item.updateAvailable && item.installed && !item.installed.enabled && marketplaceMessages.t('off')]
    .filter(Boolean)
    .join(' · ');
  return (
    <article className={cn(CARD, rowOnPhone && ROW_ON_PHONE)} data-testid="marketplace-card">
      <div className={cn('flex items-center gap-3', rowOnPhone && 'max-sm:contents')}>
        <ItemIcon kind={item.kind} icon={item.icon} slug={item.slug} {...(rowOnPhone ? { className: 'max-sm:row-span-2' } : {})} />
        <div className="min-w-0 flex-1 leading-tight">
          <h3 className="line-clamp-2 text-sm font-semibold">
            <Link
              to="/marketplace/item/$kind/$slug"
              params={{ kind: item.kind, slug: item.slug }}
              aria-label={t('open', { name: item.name })}
              className={cn(
                'after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring',
                rowOnPhone && 'max-sm:after:rounded-none max-sm:after:ring-inset',
              )}
            >
              {item.name}
            </Link>
          </h3>
          {byline && <p className="mt-0.5 truncate text-xs text-subtle">{byline}</p>}
        </div>
        <span className={cn('relative z-10 shrink-0', rowOnPhone && 'max-sm:row-span-2')}>
          <CardAction item={item} onInstall={() => setDialog('install')} onUpdate={() => setDialog('update')} />
        </span>
      </div>
      <p className={cn('line-clamp-2 text-sm text-muted', rowOnPhone && 'max-sm:col-start-2 max-sm:row-start-2 max-sm:line-clamp-1 max-sm:text-small')}>
        {item.description || marketplaceMessages.t('noDescription')}
      </p>
      {dialog && <InstallDialog open onClose={() => setDialog(null)} kind={item.kind} slug={item.slug} name={item.name} mode={dialog} />}
    </article>
  );
}
