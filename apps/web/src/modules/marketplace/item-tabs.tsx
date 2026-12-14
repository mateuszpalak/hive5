import { useState } from 'react';
import { FileText } from 'lucide-react';
import { Badge, Collapse, ListEmpty, ListGroup, ListRow, ListSection } from '@/ui';
import { ItemIcon } from './components';
import { formatBytes, formatDate, KIND_META } from './lib';
import type { CatalogItemDetail } from './types';
import { marketplaceMessages } from './messages';

const { t: tr } = marketplaceMessages;

export function DependenciesTab({ item }: { item: CatalogItemDetail }) {
  return (
    <div className="grid gap-8 md:grid-cols-2 md:items-start">
      <ListSection title={tr('requires')}>
        {item.dependencies.length === 0 ? (
          <ListEmpty>{tr('noDependencies')}</ListEmpty>
        ) : (
          <ListGroup aria-label={tr('requires')}>
            {item.dependencies.map((d) => (
              <ListRow
                key={`${d.kind}:${d.slug}`}
                to="/marketplace/item/$kind/$slug"
                params={{ kind: d.kind, slug: d.slug }}
                leading={<ItemIcon kind={d.kind} icon={null} slug={d.slug} size="sm" />}
                title={d.name ?? d.slug}
                description={`${KIND_META[d.kind].label} · ${d.range === '*' ? tr('anyVersion') : d.range}`}
                meta={!d.available ? <Badge tone="danger">{tr('notInTheCatalog')}</Badge> : d.installedVersion ? <Badge tone="success">{d.installedVersion}</Badge> : <Badge>{tr('toInstall')}</Badge>}
              />
            ))}
          </ListGroup>
        )}
      </ListSection>
      <ListSection title={tr('usedByInstalled')}>
        {item.dependents.length === 0 ? (
          <ListEmpty>{tr('noneOfTheInstalledItems')}</ListEmpty>
        ) : (
          <ListGroup aria-label={tr('usedByInstalled')}>
            {item.dependents.map((d) => (
              <ListRow
                key={`${d.kind}:${d.slug}`}
                to="/marketplace/item/$kind/$slug"
                params={{ kind: d.kind, slug: d.slug }}
                leading={<ItemIcon kind={d.kind} icon={null} slug={d.slug} size="sm" />}
                title={d.slug}
                meta={<span className="font-mono">{d.version}</span>}
              />
            ))}
          </ListGroup>
        )}
      </ListSection>
    </div>
  );
}

export function ChangelogTab({ item }: { item: CatalogItemDetail }) {
  const fresh = new Set(item.changelogSinceInstalled.map((c) => c.version));
  if (item.changelog.length === 0) return <ListEmpty>{tr('noChangeHistory')}</ListEmpty>;
  return (
    <ol className="flex flex-col">
      {item.changelog.map((c) => (
        <li key={c.version} className="flex flex-col gap-1 border-b border-line py-3 sm:flex-row sm:gap-4">
          <span className="flex shrink-0 items-baseline gap-3 sm:contents">
            <span className="font-mono text-small text-ink sm:w-14 sm:shrink-0">{c.version}</span>
            <span className="text-small text-muted sm:w-28 sm:shrink-0">{c.date ? formatDate(c.date) : ''}</span>
          </span>
          <span className="min-w-0 flex-1 text-sm leading-[1.45]">
            {fresh.has(c.version) && (
              <Badge tone="working" className="mr-2 align-middle">
                {tr('newSinceYourVersion')}
              </Badge>
            )}
            {c.version === item.installed?.version && (
              <Badge tone="success" className="mr-2 align-middle">
                {tr('installed3')}
              </Badge>
            )}
            <span className="whitespace-pre-wrap">{c.notes}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

export function FilesTab({ item }: { item: CatalogItemDetail }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      <p className="text-xs break-all text-muted">
        {tr('versionSha256')} {item.version}: <code className="font-mono text-ink">{item.sha256}</code>
      </p>
      <ul data-list-group className="divide-y divide-line overflow-hidden rounded-xl border border-line">
        {item.files.map((f) => (
          <li key={f.path}>
            <button
              type="button"
              className="flex min-h-11 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors duration-(--motion-exit) hover:bg-selected disabled:cursor-default disabled:hover:bg-transparent motion-reduce:transition-none"
              disabled={f.content === null}
              onClick={() => setOpen(open === f.path ? null : f.path)}
              aria-expanded={open === f.path}
            >
              <FileText className="size-4 text-muted" />
              <span className="flex-1 truncate font-mono text-sm">{f.path}</span>
              <span className="text-xs text-muted">{formatBytes(f.size)}</span>
            </button>
            <Collapse open={open === f.path && f.content !== null}>
              <pre className="mx-3 mb-3 max-h-[60vh] overflow-auto rounded-lg border border-line bg-panel p-3 font-mono text-xs scrollbar-thin">{f.content}</pre>
            </Collapse>
          </li>
        ))}
      </ul>
    </div>
  );
}
