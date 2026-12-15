import { useEffect, useRef, useState } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { lastSeenReleaseOf } from '@hive/contracts';
import { Button, DEFAULT_MASCOT, PlushMascot, Dialog, Disclosure, cn } from '@/ui';
import { useSession } from '../session';
import { whatsNewMessages } from './messages';
import { releaseMeta } from './release-meta';
import type { Release, ReleaseHighlight } from './releases';
import { RELEASES } from './releases';
import { releaseMessages } from './releases.messages';
import { whatsNewFor } from './show';
import { APP_VERSION } from './version';

const STRETCH = 'outline-none after:absolute after:inset-0 after:content-[""] focus-visible:after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring';

const CHEVRON = 'size-3.5 shrink-0 text-subtle transition-transform duration-(--motion-exit) group-hover/hl:translate-x-0.5 motion-reduce:transition-none';

function HighlightTitle({ highlight, onNavigate, chevron = true }: { highlight: ReleaseHighlight; onNavigate?: () => void; chevron?: boolean }) {
  const title = releaseMessages.tKey(highlight.title);
  if (!highlight.link) return <p className="text-sm font-semibold text-ink">{title}</p>;
  return (
    <Link to={highlight.link} onClick={onNavigate} className={cn('flex items-center gap-1 text-sm font-semibold text-ink', STRETCH)}>
      {title}
      {chevron && <ChevronRight className={CHEVRON} aria-hidden />}
    </Link>
  );
}

function HighlightRow({ highlight, onNavigate }: { highlight: ReleaseHighlight; onNavigate?: () => void }) {
  const Icon = highlight.icon;
  return (
    <li className="group/hl relative flex gap-3 rounded-md px-2 py-2 transition-colors duration-(--motion-exit) has-[a]:hover:bg-selected motion-reduce:transition-none">
      <span className="grid size-6 shrink-0 place-items-center rounded-sm bg-raised text-muted [&>svg]:size-3.5" aria-hidden>
        <Icon />
      </span>
      <div className="min-w-0 flex-1">
        <HighlightTitle highlight={highlight} {...(onNavigate ? { onNavigate } : {})} />
        <p className="mt-0.5 text-xs leading-normal text-pretty text-muted">{releaseMessages.tKey(highlight.body)}</p>
        {highlight.image && <img src={highlight.image} alt="" loading="lazy" className="mt-2 w-full rounded-md border border-line" />}
      </div>
    </li>
  );
}

export function ReleaseHighlights({ release, onNavigate, className }: { release: Release; onNavigate?: () => void; className?: string }) {
  return (
    <ul role="list" className={cn('-mx-2 space-y-0.5', className)}>
      {release.highlights.map((h) => (
        <HighlightRow key={h.id} highlight={h} {...(onNavigate ? { onNavigate } : {})} />
      ))}
    </ul>
  );
}

export function ReleaseHighlightCards({ release }: { release: Release }) {
  return (
    <ul role="list" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {release.highlights.map((h) => {
        const Icon = h.icon;
        return (
          <li
            key={h.id}
            className="group/hl relative flex flex-col gap-1.5 rounded-lg border border-line bg-panel p-3.5 transition-colors duration-(--motion-exit) has-[a]:hover:border-line-strong has-[a]:hover:bg-selected motion-reduce:transition-none"
          >
            <span className="flex items-center justify-between gap-2">
              <Icon className="size-4 text-muted" aria-hidden />
              {h.link && <ChevronRight className={CHEVRON} aria-hidden data-testid="highlight-chevron" />}
            </span>
            <HighlightTitle highlight={h} chevron={false} />
            <p className="text-xs leading-normal text-pretty text-muted">{releaseMessages.tKey(h.body)}</p>
            {h.image && <img src={h.image} alt="" loading="lazy" className="mt-1 w-full rounded-md border border-line" />}
          </li>
        );
      })}
    </ul>
  );
}

export function ReleaseMark() {
  return (
    <span aria-hidden data-mood="idle" className="relative size-18 shrink-0 rounded-[18px] bg-honey-tint">
      <PlushMascot image={DEFAULT_MASCOT} live className="inset-[10%]" />
    </span>
  );
}

export function ReleaseDetails({ release }: { release: Release }) {
  if (!release.details?.length) return null;
  return (
    <ul role="list" className="space-y-1.5 pl-6 text-sm text-muted">
      {release.details.map((key) => (
        <li key={key} className="relative text-pretty before:absolute before:top-[0.55em] before:-left-3.5 before:size-1 before:rounded-full before:bg-line-strong before:content-['']">
          {releaseMessages.tKey(key)}
        </li>
      ))}
    </ul>
  );
}

export function WhatsNewDialog({ releases, open, onClose }: { releases: Release[]; open: boolean; onClose: () => void }) {
  const { t } = whatsNewMessages.useT();
  const [newest, ...older] = releases;
  if (!newest) return null;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      title={releaseMessages.tKey(newest.title)}
      description={<span className="font-mono text-xs">{releaseMeta(newest)}</span>}
      footer={
        <>
          <Link
            to="/whats-new"
            onClick={onClose}
            className="mr-auto inline-flex h-control-md items-center rounded-sm px-2 text-xs font-medium text-muted outline-none hover:bg-selected hover:text-ink focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('allUpdates')}
          </Link>
          <Button variant="primary" onClick={onClose} data-autofocus>
            {t('gotIt')}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-pretty text-muted">{releaseMessages.tKey(newest.summary)}</p>
      <ReleaseHighlights release={newest} onNavigate={onClose} />
      {(newest.details?.length ?? 0) > 0 && (
        <Disclosure title={t('seeAll')} className="mt-3 border-t border-line pt-2">
          <ReleaseDetails release={newest} />
        </Disclosure>
      )}
      {older.length > 0 && (
        <Disclosure title={t('earlier', { count: older.length })} className="mt-1 border-t border-line pt-2">
          <div className="space-y-5">
            {older.map((r) => (
              <section key={r.version} className="space-y-2">
                <div>
                  <h4 className="text-sm font-semibold">{releaseMessages.tKey(r.title)}</h4>
                  <p className="text-xs text-muted tabular-nums">{releaseMeta(r)}</p>
                </div>
                <ReleaseHighlights release={r} onNavigate={onClose} />
                <ReleaseDetails release={r} />
              </section>
            ))}
          </div>
        </Disclosure>
      )}
    </Dialog>
  );
}

export function WhatsNewHost({ releases = RELEASES, version = APP_VERSION }: { releases?: readonly Release[]; version?: string }) {
  const { settings, updateSettings } = useSession();
  const onPage = useRouterState({ select: (s) => s.location.pathname === '/whats-new' });
  const [decision] = useState(() => whatsNewFor(releases, version, lastSeenReleaseOf(settings)));
  const [open, setOpen] = useState(decision.kind === 'show' && !onPage);
  const stamped = useRef(false);

  const markSeen = () => {
    if (stamped.current) return;
    stamped.current = true;
    void updateSettings({ lastSeenRelease: version }).catch(() => {
      stamped.current = false;
    });
  };

  useEffect(() => {
    if (decision.kind === 'stamp' || (decision.kind === 'show' && onPage)) markSeen();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per app start
  }, []);

  if (decision.kind !== 'show') return null;
  return (
    <WhatsNewDialog
      releases={decision.releases}
      open={open}
      onClose={() => {
        setOpen(false);
        markSeen();
      }}
    />
  );
}
