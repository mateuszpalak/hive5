import { Sparkles } from 'lucide-react';
import { Badge, Disclosure, EmptyState, PageHeader } from '@/ui';
import { whatsNewMessages } from './messages';
import { RELEASES, type Release } from './releases';
import { releaseMessages } from './releases.messages';
import { releasesUpTo } from './show';
import { APP_VERSION } from './version';
import { releaseMeta } from './release-meta';
import { ReleaseDetails, ReleaseHighlightCards, ReleaseHighlights, ReleaseMark } from './WhatsNew';

function ReleaseArticle({ release, current, first }: { release: Release; current: boolean; first: boolean }) {
  const { t } = whatsNewMessages.useT();
  const headingId = `release-${release.version.replace(/[^0-9a-z]/gi, '-')}`;
  return (
    <article aria-labelledby={headingId} className="space-y-4">
      <header className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 id={headingId} className={first ? 'text-xl font-semibold text-balance' : 'text-lg font-semibold text-balance'}>
              {releaseMessages.tKey(release.title)}
            </h2>
            {current && (
              <Badge tone="idle" dot={false}>
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-honey" />
                {t('current')}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 font-mono text-xs text-subtle">{releaseMeta(release)}</p>
          <p className="mt-2 max-w-prose text-sm leading-relaxed text-pretty text-muted">{releaseMessages.tKey(release.summary)}</p>
        </div>
        {first && (
          <span className="hidden sm:block">
            <ReleaseMark />
          </span>
        )}
      </header>
      {first ? <ReleaseHighlightCards release={release} /> : <ReleaseHighlights release={release} />}
      {(release.details?.length ?? 0) > 0 && (
        <Disclosure title={t('seeAll')} defaultOpen={first}>
          <ReleaseDetails release={release} />
        </Disclosure>
      )}
    </article>
  );
}

export function WhatsNewPage({ releases = RELEASES, version = APP_VERSION }: { releases?: readonly Release[]; version?: string }) {
  const { t } = whatsNewMessages.useT();
  const shown = releasesUpTo(releases, version);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader width="narrow" title={t('title')} description={t('page.description')} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl p-4 sm:p-6">
          {shown.length === 0 ? (
            <EmptyState icon={<Sparkles />} title={t('version', { version })} description={t('empty')} />
          ) : (
            <div className="divide-y divide-line [&>*]:py-8 [&>*:first-child]:pt-2">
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
