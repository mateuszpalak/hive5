import { Badge, Disclosure, EmptyState, PageHeader, PlushArt } from '@/ui';
import { whatsNewMessages } from './messages';
import { RELEASES, type Release } from './releases';
import { releaseMessages } from './releases.messages';
import { releasesUpTo } from './show';
import { APP_VERSION } from './version';
import { WHATS_NEW_MASCOT, releaseMeta } from './release-meta';
import { ReleaseDetails, ReleaseHighlights } from './WhatsNew';

function ReleaseArticle({ release, current, first }: { release: Release; current: boolean; first: boolean }) {
  const { t } = whatsNewMessages.useT();
  const headingId = `release-${release.version.replace(/[^0-9a-z]/gi, '-')}`;
  return (
    <article aria-labelledby={headingId} className="space-y-4">
      <header className="flex items-start gap-4">
        <div className="min-w-0 flex-1 space-y-1.5">
          <h2 id={headingId} className={first ? 'font-display text-2xl leading-tight font-bold text-balance' : 'text-lg font-semibold text-balance'}>
            {releaseMessages.tKey(release.title)}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted tabular-nums">{releaseMeta(release)}</span>
            {current && <Badge tone="accent">{t('current')}</Badge>}
          </div>
          <p className="max-w-prose pt-1 text-sm text-pretty text-muted">{releaseMessages.tKey(release.summary)}</p>
        </div>
        {first && <PlushArt src={WHATS_NEW_MASCOT} size="sm" still className="hidden shrink-0 sm:grid" />}
      </header>
      <ReleaseHighlights release={release} />
      {(release.details?.length ?? 0) > 0 && (
        <Disclosure title={t('seeAll')} defaultOpen={first}>
          <ReleaseDetails release={release} />
        </Disclosure>
      )}
    </article>
  );
}

/** D77: /whats-new: every release up to the running version, newest first (Support and ⌘K link here). */
export function WhatsNewPage({ releases = RELEASES, version = APP_VERSION }: { releases?: readonly Release[]; version?: string }) {
  const { t } = whatsNewMessages.useT();
  const shown = releasesUpTo(releases, version);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader width="narrow" title={t('title')} description={t('page.description')} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl p-4 sm:p-6">
          {shown.length === 0 ? (
            <EmptyState illustration={WHATS_NEW_MASCOT} title={t('version', { version })} description={t('empty')} />
          ) : (
            <div className="divide-y divide-border-faint [&>*]:py-8 [&>*:first-child]:pt-2">
              {shown.map((r, i) => (
                <ReleaseArticle key={r.version} release={r} current={r.version === version} first={i === 0} />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
