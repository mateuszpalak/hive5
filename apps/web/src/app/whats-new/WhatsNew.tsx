import { useEffect, useRef, useState } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { lastSeenReleaseOf } from '@hive/contracts';
import { Badge, Button, Dialog, Disclosure, PlushArt, cn } from '@/ui';
import { useSession } from '../session';
import { whatsNewMessages } from './messages';
import { WHATS_NEW_MASCOT, releaseMeta } from './release-meta';
import type { Release, ReleaseHighlight } from './releases';
import { RELEASES } from './releases';
import { releaseMessages } from './releases.messages';
import { whatsNewFor } from './show';
import { APP_VERSION } from './version';

/**
 * D77: "What's new" after an update. A centred dialog (a sheet on phones) with the bee from the
 * morning digest as the brand moment, the newest unseen release's highlights, "See all changes"
 * and older skipped releases folded below; one primary "Got it". Closing it in any way marks the
 * running version as seen. The /whats-new page lists every release with the same parts.
 */

function HighlightRow({ highlight, onNavigate }: { highlight: ReleaseHighlight; onNavigate?: () => void }) {
  const Icon = highlight.icon;
  const title = releaseMessages.tKey(highlight.title);
  return (
    <li className="group/hl relative flex gap-3 rounded-lg px-2 py-2 transition-colors duration-(--motion-exit) has-[a]:hover:bg-hover motion-reduce:transition-none">
      <span className="card-quiet-icon [&>svg]:size-4" aria-hidden>
        <Icon />
      </span>
      <div className="min-w-0 flex-1 pt-px">
        {highlight.link ? (
          <Link
            to={highlight.link}
            onClick={onNavigate}
            className='flex items-center gap-1 text-sm font-medium text-fg outline-none after:absolute after:inset-0 after:content-[""] focus-visible:after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring'
          >
            {title}
            <ChevronRight className="size-3.5 text-subtle transition-transform duration-(--motion-exit) group-hover/hl:translate-x-0.5 motion-reduce:transition-none" aria-hidden />
          </Link>
        ) : (
          <p className="text-sm font-medium text-fg">{title}</p>
        )}
        <p className="mt-0.5 text-sm text-pretty text-muted">{releaseMessages.tKey(highlight.body)}</p>
        {highlight.image && <img src={highlight.image} alt="" loading="lazy" className="mt-2 w-full rounded-lg border border-border-faint" />}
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

export function ReleaseDetails({ release }: { release: Release }) {
  if (!release.details?.length) return null;
  return (
    <ul role="list" className="space-y-1.5 pl-6 text-sm text-muted">
      {release.details.map((key) => (
        <li key={key} className="relative text-pretty before:absolute before:top-[0.55em] before:-left-3.5 before:size-1 before:rounded-full before:bg-border-strong before:content-['']">
          {releaseMessages.tKey(key)}
        </li>
      ))}
    </ul>
  );
}

/** the brand band at the top of the dialog: the bee on its honey glow and the version stamp */
function WhatsNewHero({ release }: { release: Release }) {
  return (
    <div className="flex flex-col items-center gap-3 bg-fill px-5 pt-6 pb-4">
      <PlushArt src={WHATS_NEW_MASCOT} size="md" className="[&_img]:h-24 sm:[&_img]:h-28" />
      <Badge tone="neutral" className="tabular-nums">
        {releaseMeta(release)}
      </Badge>
    </div>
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
      media={<WhatsNewHero release={newest} />}
      title={<span className="font-display text-xl font-bold">{releaseMessages.tKey(newest.title)}</span>}
      description={releaseMessages.tKey(newest.summary)}
      footer={
        <>
          <Link
            to="/whats-new"
            onClick={onClose}
            className="mr-auto inline-flex h-control-md items-center rounded-lg px-2 text-sm font-medium text-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('allUpdates')}
          </Link>
          <Button variant="primary" onClick={onClose} data-autofocus>
            {t('gotIt')}
          </Button>
        </>
      }
    >
      <ReleaseHighlights release={newest} onNavigate={onClose} />
      {(newest.details?.length ?? 0) > 0 && (
        <Disclosure title={t('seeAll')} className="mt-3 border-t border-border-faint pt-2">
          <ReleaseDetails release={newest} />
        </Disclosure>
      )}
      {older.length > 0 && (
        <Disclosure title={t('earlier', { count: older.length })} className="mt-1 border-t border-border-faint pt-2">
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

/**
 * Mounted once in the shell: decides after sign-in whether "What's new" shows (`whatsNewFor`).
 * A brand-new person (no `lastSeenRelease`) gets the running version stored and no dialog. The
 * decision is taken once per app start, so marking the version seen (here or on another device)
 * does not close a dialog the person is reading.
 */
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
    // first run: nothing to tell yet; from now on this person gets the notes of newer versions.
    // Opening /whats-new directly also counts as seen.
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
