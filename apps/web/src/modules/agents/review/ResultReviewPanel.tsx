import { useEffect, useId, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Check, ExternalLink, GitBranch, GitCompare, GitPullRequest, PencilLine } from 'lucide-react';
import { canMergeResult, RESULT_REVIEW_STATUS_LABELS, type ResultDiff, type ResultReview, type ResultReviewStatus, type ResultVersion } from '@hive/contracts';
import { Badge, Button, cn, Spinner, Tabs, Textarea, toast, type BadgeTone } from '@/ui';
import { relativeTime } from '../format';
import { useAcceptResult, useMergeResult, useReviewDiff, useReviseResult } from './api';
import { fileAnchor, filesLabel } from './diff-rows';
import { ResultDiffView, type DiffMode } from './ResultDiffView';

/**
 * PLQ-429 — the review of an agent's result on the run page: versions (v1, v2 …), the diff of the
 * chosen version against the base or against the previous version, and the person's decision on
 * the latest version: „Przyjmij tę wersję”, „Popraw” (feedback → the agent's next turn on the
 * caller's limit) and, only after acceptance, „Utwórz commit i PR”.
 */

export const REVIEW_STATUS_TONE = {
  pending: 'waiting',
  revising: 'info',
  accepted: 'success',
  merged: 'success',
} as const satisfies Record<ResultReviewStatus, BadgeTone>;

const MODE_KEY = 'hive.agents.reviewDiffMode';

function initialMode(): DiffMode {
  try {
    return localStorage.getItem(MODE_KEY) === 'split' ? 'split' : 'unified';
  } catch {
    return 'unified';
  }
}

function useWide(query = '(min-width: 768px)'): boolean {
  const [wide, setWide] = useState(() => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : true));
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const on = () => setWide(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return wide;
}

const shortSha = (sha: string) => sha.slice(0, 7);
const personName = (p: { name: string | null } | null) => p?.name ?? 'ktoś z zespołu';

export function ResultReviewPanel({ review, className }: { review: ResultReview; className?: string }) {
  const [selected, setSelected] = useState(review.latestVersion);
  const [compare, setCompare] = useState(false);
  const [mode, setMode] = useState<DiffMode>(initialMode);
  const wide = useWide();
  const headingId = useId();

  // a new version arrives (the agent finished a „Popraw” turn): show it
  useEffect(() => setSelected(review.latestVersion), [review.latestVersion]);

  const version = review.versions.find((v) => v.version === selected) ?? review.versions.at(-1);
  if (!version) return null;
  const against = compare && version.version > 1 ? version.version - 1 : null;
  const changeMode = (m: DiffMode) => {
    setMode(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* per-viewer convenience only */
    }
  };

  return (
    <section aria-labelledby={headingId} className={cn('space-y-3', className)} data-testid="result-review">
      <div className="flex flex-wrap items-center gap-2">
        <GitCompare className="size-4 text-muted" aria-hidden />
        <h3 id={headingId} className="text-base font-semibold">
          Przegląd wyniku
        </h3>
        <Badge tone={REVIEW_STATUS_TONE[review.status]}>{RESULT_REVIEW_STATUS_LABELS[review.status]}</Badge>
        {review.branch && (
          <Badge className="font-mono">
            <GitBranch aria-hidden />
            {review.branch}
          </Badge>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Tabs<string>
          variant="pill"
          items={review.versions.map((v) => ({
            id: String(v.version),
            label: `v${v.version}`,
            ...(v.status === 'accepted' ? { badge: <Check className="size-3.5 text-success" aria-label="przyjęta" /> } : {}),
          }))}
          value={String(version.version)}
          onChange={(id) => setSelected(Number(id))}
        />
        {version.version > 1 && (
          <label className="flex min-h-control-sm cursor-pointer items-center gap-2 text-sm text-muted pointer-coarse:min-h-control-md">
            <input type="checkbox" className="size-4 accent-accent" checked={compare} onChange={(e) => setCompare(e.target.checked)} />
            Porównaj z v{version.version - 1}
          </label>
        )}
        {wide && (
          <Tabs<DiffMode>
            variant="pill"
            className="ml-auto"
            items={[
              { id: 'unified', label: 'Jednolity' },
              { id: 'split', label: 'Obok siebie' },
            ]}
            value={mode}
            onChange={changeMode}
          />
        )}
      </div>

      <DecisionBar review={review} version={version} onShowLatest={() => setSelected(review.latestVersion)} />

      {version.feedback && (
        <figure className="rounded-lg border border-border bg-surface px-3 py-2 text-sm">
          <figcaption className="text-xs text-muted">
            v{version.version} odpowiada na poprawkę od {personName(version.feedbackBy)}:
          </figcaption>
          <blockquote className="mt-1 line-clamp-6 whitespace-pre-wrap">{version.feedback}</blockquote>
        </figure>
      )}

      <VersionDiff reviewId={review.id} version={version} against={against} mode={wide ? mode : 'unified'} />
    </section>
  );
}

function VersionDiff({ reviewId, version, against, mode }: { reviewId: string; version: ResultVersion; against: number | null; mode: DiffMode }) {
  const diff = useReviewDiff(reviewId, version.version, against);
  if (diff.isLoading)
    return (
      <p className="flex items-center gap-2 text-sm text-muted">
        <Spinner className="size-4" /> Wczytuję zmiany…
      </p>
    );
  if (diff.isError || !diff.data)
    return (
      <p role="alert" className="text-sm text-danger">
        {(diff.error as Error | null)?.message ?? 'Nie udało się wczytać zmian.'}
      </p>
    );
  return <DiffBody diff={diff.data} mode={mode} />;
}

function DiffBody({ diff, mode }: { diff: ResultDiff; mode: DiffMode }) {
  const additions = diff.files.reduce((n, f) => n + f.additions, 0);
  const deletions = diff.files.reduce((n, f) => n + f.deletions, 0);
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(12rem,16rem)_minmax(0,1fr)]">
      <nav aria-label="Zmienione pliki" className="lg:sticky lg:top-0 lg:self-start">
        <p className="mb-1 text-xs text-muted">
          {filesLabel(diff.files.length)} · <span className="text-success">+{additions}</span> <span className="text-danger">−{deletions}</span>
          {diff.from !== null ? ` · względem v${diff.from}` : ' · względem stanu przed pracą agenta'}
        </p>
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface text-xs">
          {diff.files.map((f) => (
            <li key={f.path}>
              <a href={`#${fileAnchor(f.path)}`} className="flex min-h-control-sm items-center gap-2 px-2.5 py-1 hover:bg-surface-2 pointer-coarse:min-h-control-md">
                <span className="min-w-0 flex-1 truncate font-mono" title={f.path}>
                  {f.path}
                </span>
                <span className="shrink-0 tabular-nums">
                  <span className="text-success">+{f.additions}</span> <span className="text-danger">−{f.deletions}</span>
                </span>
              </a>
            </li>
          ))}
        </ul>
        {diff.truncated && <p className="mt-1 text-xs text-muted">Nie wszystkie pliki się zmieściły — pełny diff jest na gałęzi zadania.</p>}
      </nav>
      <ResultDiffView className="min-w-0" files={diff.files} mode={mode} />
    </div>
  );
}

function DecisionBar({ review, version, onShowLatest }: { review: ResultReview; version: ResultVersion; onShowLatest: () => void }) {
  const accept = useAcceptResult();
  const revise = useReviseResult();
  const merge = useMergeResult();
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const feedbackId = useId();
  const latest = version.version === review.latestVersion;
  const mergeable = canMergeResult(review);
  const fail = (title: string) => (err: unknown) => toast.error(title, { description: (err as Error).message });

  if (review.merge) {
    const m = review.merge;
    return (
      <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm">
        <Badge tone="success">Zapisano</Badge>
        <span className="min-w-0 flex-1">
          Commit <span className="font-mono">{shortSha(m.commitSha)}</span> na gałęzi <span className="font-mono">{m.branch}</span> · {personName(m.by)}, {relativeTime(m.at)}
          {m.pushError && <span className="block text-xs text-danger">{m.pushError}</span>}
          {!m.pushed && !m.pushError && <span className="block text-xs text-muted">Repozytorium nie ma zdalnego źródła — gałąź jest tylko lokalnie.</span>}
        </span>
        {m.pullRequestUrl && (
          <a
            href={m.pullRequestUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-control-sm items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-medium hover:bg-surface-2 pointer-coarse:h-control-md"
          >
            <ExternalLink className="size-3.5" aria-hidden /> Otwórz PR na GitHubie
          </a>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2 rounded-lg border border-border bg-surface px-3 py-2.5">
      <p className="text-sm" role="status">
        {!latest ? (
          <>
            Oglądasz v{version.version}. Decyzja dotyczy najnowszej wersji v{review.latestVersion}.{' '}
            <button type="button" onClick={onShowLatest} className="font-medium text-link underline-offset-2 hover:underline">
              Pokaż v{review.latestVersion}
            </button>
          </>
        ) : review.status === 'revising' ? (
          <span className="inline-flex items-center gap-2">
            <Spinner className="size-4" /> Agent poprawia v{version.version} — nowa wersja pojawi się tutaj.
            {review.revisionRunId && (
              <Link to="/agents/runs/$runId" params={{ runId: review.revisionRunId }} className="font-medium text-link underline-offset-2 hover:underline">
                Przebieg poprawki
              </Link>
            )}
          </span>
        ) : review.status === 'accepted' ? (
          <>
            Przyjęta przez <span className="font-medium">{personName(review.acceptedBy)}</span>
            {review.acceptedAt && <span className="text-muted"> · {relativeTime(review.acceptedAt)}</span>}
          </>
        ) : (
          <>
            v{version.version} · {filesLabel(version.files.length)} · <span className="text-success">+{version.additions}</span> <span className="text-danger">−{version.deletions}</span>
            <span className="text-muted"> — przejrzyj zmiany i zdecyduj.</span>
          </>
        )}
      </p>

      {latest && review.canDecide && review.status !== 'revising' && (
        <div className="flex flex-wrap items-center gap-2">
          {review.status === 'pending' && (
            <Button
              variant="primary"
              size="sm"
              icon={<Check className="size-4" />}
              loading={accept.isPending}
              onClick={() => accept.mutate({ reviewId: review.id, version: version.version }, { onError: fail('Nie udało się przyjąć wersji') })}
            >
              Przyjmij tę wersję
            </Button>
          )}
          <Button variant="outline" size="sm" icon={<PencilLine className="size-4" />} aria-expanded={revising} aria-controls={feedbackId} onClick={() => setRevising((r) => !r)}>
            Popraw
          </Button>
          <Button
            variant={mergeable ? 'primary' : 'secondary'}
            size="sm"
            icon={<GitPullRequest className="size-4" />}
            disabled={!mergeable}
            aria-describedby={mergeable ? undefined : `${feedbackId}-merge`}
            loading={merge.isPending}
            onClick={() =>
              merge.mutate(
                { reviewId: review.id, version: version.version },
                { onSuccess: (r) => toast.success(r.merge?.pushed ? 'Wypchnięto gałąź — otwórz PR' : 'Zapisano commit na gałęzi zadania'), onError: fail('Nie udało się zapisać wersji') },
              )
            }
          >
            Utwórz commit i PR
          </Button>
          {!mergeable && (
            <span id={`${feedbackId}-merge`} className="text-xs text-muted">
              Dostępne po przyjęciu najnowszej wersji.
            </span>
          )}
        </div>
      )}

      {latest && review.canDecide && revising && review.status !== 'revising' && (
        <form
          id={feedbackId}
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!feedback.trim()) return;
            revise.mutate(
              { reviewId: review.id, version: version.version, feedback: feedback.trim(), requestId },
              {
                onSuccess: () => {
                  setRevising(false);
                  setFeedback('');
                  setRequestId(crypto.randomUUID());
                  toast.success('Wysłano poprawkę agentowi');
                },
                onError: fail('Nie udało się wysłać poprawki'),
              },
            );
          }}
        >
          <label htmlFor={`${feedbackId}-text`} className="block text-sm font-medium">
            Co agent ma poprawić w v{version.version}?
          </label>
          <Textarea
            id={`${feedbackId}-text`}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            rows={3}
            maxLength={20_000}
            placeholder="Np. przywróć walidację kwoty i dopisz test dla wartości ujemnych."
          />
          <p className="text-xs text-muted">Agent dostanie to jako kolejną turę w tej samej sesji. Poprawka działa na Twoim limicie.</p>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" size="sm" loading={revise.isPending} disabled={!feedback.trim()}>
              Wyślij agentowi
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setRevising(false)}>
              Anuluj
            </Button>
          </div>
        </form>
      )}

      {!review.canDecide && latest && <p className="text-xs text-muted">Decyzję podejmuje człowiek w aplikacji Hive5.</p>}
    </div>
  );
}
