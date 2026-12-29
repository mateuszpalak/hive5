import { BROWSER_PHASES, BROWSER_VIEWPORTS, type BrowserPageFindings, type EvidenceBrowserCheck, type EvidenceRecording, type EvidenceScreenshot } from '@hive/contracts';
import { apiUrl, platform, useAttachmentSrc } from '@/shell';
import { Disclosure } from '@/ui';
import { formatDateTime } from '../meta';
import { browserCheckMessages } from './browser-checks.messages';

const { t } = browserCheckMessages;
const SHORT_COMMIT = 10;

function Screenshot({ shot, label }: { shot: EvidenceScreenshot; label: string }) {
  const { src, error } = useAttachmentSrc(shot.url);
  const image = src && <img src={src} alt={label} width={shot.width} height={shot.height} loading="lazy" className="h-auto max-h-96 w-auto max-w-full rounded-md border border-line object-contain" />;
  return (
    <figure className="space-y-1">
      {image && platform.isNative ? (
        image
      ) : image ? (
        <a href={apiUrl(shot.url)} target="_blank" rel="noopener noreferrer" className="inline-block rounded-md">
          {image}
        </a>
      ) : null}
      {error && <p className="text-small text-muted">{t('imageFailed')}</p>}
      <figcaption className="text-small break-all text-muted">
        {shot.name} · {shot.address}
      </figcaption>
    </figure>
  );
}

function clock(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function Recording({ film, label }: { film: EvidenceRecording; label: string }) {
  const { src, error } = useAttachmentSrc(film.url);
  return (
    <figure className="space-y-1" data-testid="browser-recording">
      {src && (
        <video
          src={src}
          controls
          muted
          playsInline
          preload="metadata"
          width={film.width}
          height={film.height}
          aria-label={label}
          className="h-auto max-h-96 w-auto max-w-full rounded-md border border-line bg-panel"
        />
      )}
      {error && <p className="text-small text-muted">{t('recordingFailed')}</p>}
      <figcaption className="text-small text-muted">
        {t('recording', { time: clock(film.durationMs) })}
        {film.cut && ` ${t('recordingCut')}`}
      </figcaption>
    </figure>
  );
}

function Findings({ page }: { page: BrowserPageFindings }) {
  const requests = page.failedRequests.map((r) => `${r.method} ${r.url}: ${r.blocked ? t('blocked') : (r.error ?? r.status ?? '')}`);
  const lists = [
    { title: t('consoleErrors', { count: page.consoleErrors.length }), items: page.consoleErrors },
    { title: t('failedRequests', { count: requests.length }), items: requests },
  ];
  return (
    <>
      {page.stepError && <p className="text-sm break-words">{t('stepError', { step: page.stepError.step, message: page.stepError.message })}</p>}
      {lists.map(({ title, items }) =>
        items.length === 0 ? (
          <p key={title} className="text-small text-muted">
            {title}
          </p>
        ) : (
          <Disclosure key={title} title={title}>
            <ul className="max-h-48 space-y-1 overflow-auto rounded-md bg-raised px-3 py-2 font-mono text-xs">
              {items.map((item, i) => (
                <li key={i} className="break-all whitespace-pre-wrap">
                  {item}
                </li>
              ))}
            </ul>
          </Disclosure>
        ),
      )}
    </>
  );
}

function versionOf(check: EvidenceBrowserCheck): string {
  if (!check.commitSha) return t('noCommit');
  return t(check.uncommitted ? 'commitWithChanges' : 'commit', { commit: check.commitSha.slice(0, SHORT_COMMIT) });
}

function Check({ check }: { check: EvidenceBrowserCheck }) {
  const { page, reason } = check;
  return (
    <div className="min-w-0 space-y-1.5" data-testid="browser-check">
      <p className="text-sm">
        <span className="font-medium">{t(`phase.${check.phase}`)}</span>
        {check.outdated && <span className="text-muted"> · {t('outdated')}</span>}
      </p>
      {reason && (
        <div className="space-y-0.5 text-sm">
          <p>
            {t('notChecked')} {t(`reason.${reason}`)}
          </p>
          {check.detail && <p className="text-small break-words text-muted">{check.detail}</p>}
        </div>
      )}
      {check.recording && (
        <Recording film={check.recording} label={`${t(`phase.${check.phase}`)}, ${t(`viewport.${check.viewport}`)}: ${t('recording', { time: clock(check.recording.durationMs) })}`} />
      )}
      {check.screenshots.map((shot) => (
        <Screenshot key={shot.fileId} shot={shot} label={`${t(`phase.${check.phase}`)}, ${t(`viewport.${check.viewport}`)}: ${shot.name}`} />
      ))}
      {page && <Findings page={page} />}
      <p className="text-small break-words text-muted">
        {t('attachedBy', { name: check.authorName })} · {[...(reason ? [] : [versionOf(check), check.browser]), formatDateTime(check.createdAt)].filter(Boolean).join(' · ')}
      </p>
    </div>
  );
}

function latest(checks: readonly EvidenceBrowserCheck[]): EvidenceBrowserCheck | undefined {
  return checks.findLast((c) => !c.outdated) ?? checks.at(-1);
}

export function BrowserChecks({ checks }: { checks: readonly EvidenceBrowserCheck[] }) {
  const views = BROWSER_VIEWPORTS.flatMap((viewport) => {
    const newest = BROWSER_PHASES.flatMap((phase) => latest(checks.filter((c) => c.viewport === viewport && c.phase === phase)) ?? []);
    return newest.length > 0 ? [{ viewport, newest }] : [];
  });
  const shown = new Set(views.flatMap((v) => v.newest.map((c) => c.id)));
  const earlier = checks.filter((c) => !shown.has(c.id));
  return (
    <Disclosure title={t('title')} defaultOpen>
      <div className="space-y-4">
        <p className="text-small text-muted">{t('claim')}</p>
        {views.map(({ viewport, newest }) => (
          <section key={viewport} aria-label={t(`viewport.${viewport}`)} className="space-y-2">
            <h4 className="text-small font-medium text-muted">{t(`viewport.${viewport}`)}</h4>
            <div className="grid gap-4 sm:grid-cols-2">
              {newest.map((check) => (
                <Check key={check.id} check={check} />
              ))}
            </div>
          </section>
        ))}
        {earlier.length > 0 && (
          <Disclosure title={t('earlier', { count: earlier.length })}>
            <div className="space-y-4">
              {earlier.toReversed().map((check) => (
                <section key={check.id} className="space-y-1">
                  <h4 className="text-small font-medium text-muted">{t(`viewport.${check.viewport}`)}</h4>
                  <Check check={check} />
                </section>
              ))}
            </div>
          </Disclosure>
        )}
      </div>
    </Disclosure>
  );
}
