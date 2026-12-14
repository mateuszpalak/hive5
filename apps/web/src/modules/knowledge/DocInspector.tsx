import type { ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ArrowLeft, ArrowRight, Bot } from 'lucide-react';
import { Button, Spinner } from '@/ui';
import { useVersions } from './api';
import { useScopeLabel } from './components';
import { formatDateTime, timeAgo, TYPE_LABEL, TYPE_SHORT } from './labels';
import type { DocDetail, DocSummary } from './types';
import { knowledgeMessages } from './messages';
import { docMessages } from './doc.messages';

const { t: tr } = knowledgeMessages;
const { t } = docMessages;

const SECTION = 'border-t border-line pt-3.5';
const HEADING = 'pb-2 text-xs font-medium text-subtle';

function Prop({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2.5">
      <dt className="w-[70px] shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
    </div>
  );
}

function LinkRow({ doc, direction, onOpen }: { doc: DocSummary; direction: 'to' | 'from'; onOpen: (id: string) => void }) {
  const Icon = direction === 'to' ? ArrowRight : ArrowLeft;
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(doc.id)}
        title={direction === 'to' ? t('linksTo') : t('linkedFrom')}
        className="-mx-1.5 flex min-h-7 w-[calc(100%+0.75rem)] items-center gap-2 rounded-sm px-1.5 text-left transition-colors hover:bg-selected focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:min-h-touch"
      >
        <Icon className="size-3.5 shrink-0 text-subtle" aria-label={direction === 'to' ? t('linksTo') : t('linkedFrom')} />
        <span className="min-w-0 flex-1 truncate">{doc.title}</span>
        <span className="shrink-0 font-mono text-xs text-subtle">{TYPE_SHORT[doc.type]}</span>
      </button>
    </li>
  );
}

function Versions({ docId, onHistory }: { docId: string; onHistory: () => void }) {
  const versions = useVersions(docId);
  return (
    <section className={SECTION} aria-label={t('versions')}>
      <h2 className={HEADING}>{t('versions')}</h2>
      {versions.isLoading ? (
        <Spinner className="size-4" />
      ) : (
        <ul>
          {(versions.data ?? []).slice(0, 3).map((v) => (
            <li key={v.version} className="flex h-7 items-center gap-2">
              <span className="w-7 shrink-0 font-mono text-xs text-muted">v{v.version}</span>
              <span className="flex min-w-0 flex-1 items-center gap-1 truncate">
                {v.author.kind === 'agent' && <Bot className="size-3 shrink-0 text-muted" aria-hidden />}
                <span className="truncate">{v.authorName}</span>
              </span>
              <span className="shrink-0 text-small text-subtle" title={formatDateTime(v.createdAt)}>
                {timeAgo(v.createdAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <Button size="sm" className="mt-1.5" onClick={onHistory}>
        {t('compare')}
      </Button>
    </section>
  );
}

export function DocInspector({ detail, onHistory }: { detail: DocDetail; onHistory: () => void }) {
  const navigate = useNavigate();
  const scopeLabel = useScopeLabel();
  const open = (id: string) => void navigate({ to: '/knowledge/doc/$docId', params: { docId: id } as never });
  const { doc } = detail;
  const scope = doc.scope.kind === 'project' ? `${tr('scope.project')} · ${scopeLabel(doc.scope)}` : scopeLabel(doc.scope);
  const noLinks = detail.links.length === 0 && detail.backlinks.length === 0;
  return (
    <div className="flex flex-col gap-4 text-sm">
      <dl className="flex flex-col gap-2">
        <Prop label={t('prop.type')}>{TYPE_LABEL[doc.type]}</Prop>
        <Prop label={t('prop.scope')}>{scope}</Prop>
        {doc.tags.length > 0 && <Prop label={t('prop.tags')}>{doc.tags.join(', ')}</Prop>}
        <Prop label={t('prop.author')}>{detail.authorName}</Prop>
        <Prop label={t('prop.created')}>{formatDateTime(doc.createdAt)}</Prop>
        {detail.source === 'marketplace' && (
          <Prop label={t('prop.source')}>
            <span className="font-mono text-xs">
              {detail.sourceSlug}@{detail.sourceVersion}
            </span>
          </Prop>
        )}
      </dl>
      <section className={SECTION} aria-label={t('linksTitle')}>
        <h2 className={HEADING}>{t('linksTitle')}</h2>
        {noLinks ? (
          <p className="text-small text-muted">{t('noLinks')}</p>
        ) : (
          <ul>
            {detail.links.map((d) => (
              <LinkRow key={`to-${d.id}`} doc={d} direction="to" onOpen={open} />
            ))}
            {detail.backlinks.map((d) => (
              <LinkRow key={`from-${d.id}`} doc={d} direction="from" onOpen={open} />
            ))}
          </ul>
        )}
      </section>
      <Versions docId={doc.id} onHistory={onHistory} />
      <p className={`${SECTION} text-small text-muted`}>{t(`access.${doc.scope.kind}`)}</p>
      {detail.source === 'marketplace' && <p className="text-small text-muted">{tr('rulesInstalledFromTheMarketplace')}</p>}
    </div>
  );
}
