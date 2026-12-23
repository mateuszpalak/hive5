import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowUpCircle, Download, Users } from 'lucide-react';
import { Badge, Button } from '@/ui';
import { ItemIcon, KindBadge } from './components';
import { InstallDialog } from './InstallDialog';
import { canInstallMarketplaceItem, canUpdateInstallation, useMarketplaceActor } from './permissions';
import type { CatalogItemView } from './types';
import { browseMessages } from './browse.messages';
import { marketplaceMessages } from './messages';

const MAX_TAGS = 2;

function CardAction({ item, onInstall, onUpdate }: { item: CatalogItemView; onInstall: () => void; onUpdate: () => void }) {
  const { t } = browseMessages.useT();
  const actor = useMarketplaceActor();
  const canInstall = canInstallMarketplaceItem(actor.role, item);
  if (item.installed && item.updateAvailable && canUpdateInstallation(actor, item.installed))
    return (
      <Button size="sm" variant="primary" icon={<ArrowUpCircle className="size-3.5" />} onClick={onUpdate}>
        {t('updateTo', { version: item.latestVersion })}
      </Button>
    );
  if (item.installed && item.updateAvailable) return <Badge tone="warning">{t('updateTo', { version: item.latestVersion })}</Badge>;
  if (item.installed) return <Badge tone="success">{t('installed')}</Badge>;
  if (!item.installable) return <Badge>{marketplaceMessages.t('comingSoon')}</Badge>;
  if (!canInstall) return <Badge>{t('adminsInstall')}</Badge>;
  return (
    <Button size="sm" variant="primary" icon={<Download className="size-3.5" />} onClick={onInstall}>
      {t('install')}
    </Button>
  );
}

export function ItemCard({ item, showKind }: { item: CatalogItemView; showKind?: boolean }) {
  const { t } = browseMessages.useT();
  const [dialog, setDialog] = useState<null | 'install' | 'update'>(null);
  return (
    <article
      className="group relative flex min-h-44 flex-col gap-2.5 rounded-xl border border-line bg-panel p-4 transition-colors focus-within:border-line-strong hover:border-line-strong hover:bg-selected"
      data-testid="marketplace-card"
    >
      <div className="flex items-center gap-3">
        <ItemIcon kind={item.kind} icon={item.icon} slug={item.slug} />
        <div className="min-w-0 flex-1 leading-tight">
          <h3 className="truncate text-sm font-semibold">
            <Link
              to="/marketplace/item/$kind/$slug"
              params={{ kind: item.kind, slug: item.slug }}
              aria-label={t('open', { name: item.name })}
              className="after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"
            >
              {item.name}
            </Link>
          </h3>
          <p className="truncate font-mono text-xs text-subtle">{t('byline', { version: `v${item.latestVersion}`, author: item.author })}</p>
        </div>
      </div>
      <p className="line-clamp-2 min-h-[2.5rem] text-sm text-muted">{item.description || marketplaceMessages.t('noDescription')}</p>
      <div className="mt-auto flex min-w-0 flex-wrap items-center gap-1.5">
        {showKind && <KindBadge kind={item.kind} />}
        {item.source === 'org' && (
          <Badge>
            <Users className="size-3" />
            {marketplaceMessages.t('organization2')}
          </Badge>
        )}
        {item.installed && !item.installed.enabled && <Badge>{marketplaceMessages.t('off')}</Badge>}
        {item.tags.slice(0, MAX_TAGS).map((tag) => (
          <Badge key={tag} tone="tag" className="max-w-32 truncate">
            {tag}
          </Badge>
        ))}
        <span className="relative z-10 ml-auto">
          <CardAction item={item} onInstall={() => setDialog('install')} onUpdate={() => setDialog('update')} />
        </span>
      </div>
      {dialog && <InstallDialog open onClose={() => setDialog(null)} kind={item.kind} slug={item.slug} name={item.name} mode={dialog} />}
    </article>
  );
}
