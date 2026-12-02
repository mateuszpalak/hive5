import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUpRight, Cpu, FileCode2, SearchCheck } from 'lucide-react';
import { rankFindings, severityCounts, REVIEW_SEVERITIES, type AuthorModel, type MergedFinding, type ReviewerView, type ReviewSeverity, type ReviewView } from '@hive/contracts';
import { api } from '@/lib/api';
import { Badge, Markdown, cn, type BadgeTone } from '@/ui';
import { useSession } from '../session';
import { reviewFindingsMessages } from './messages';

const { t } = reviewFindingsMessages;

/**
 * PLQ-542 (D52, D28): a code review with its models. One panel for every place a review shows up:
 * the workflow run page (merged findings of several reviewers), the agent run page (one reviewer,
 * e.g. from chat or an automation). Neutral surfaces; state only in chips (D15). Findings are agent
 * output: shown as data, never acted on.
 */

/** Provider id → display name ("claude" → "Claude"); the ids themselves while loading. */
export function useProviderNames(): Record<string, string> {
  const { org } = useSession();
  const q = useQuery({
    queryKey: ['shell', 'provider-names', org.id],
    queryFn: async () => (await api.get<{ providers: { id: string; name: string }[] }>('/api/agents/providers')).providers,
    staleTime: 5 * 60_000,
  });
  return useMemo(() => Object.fromEntries((q.data ?? []).map((p) => [p.id, p.name])), [q.data]);
}

/** A provider's display name; the capitalized id when it is not known (e.g. a provider no longer installed). */
export function providerName(provider: string, names: Record<string, string> = {}): string {
  return names[provider] ?? (provider ? provider.charAt(0).toUpperCase() + provider.slice(1) : provider);
}

export function modelLabel(provider: string, model: string | null, names: Record<string, string> = {}): string {
  const name = providerName(provider, names);
  return model ? `${name} ${model}` : name;
}

/** A neutral chip naming a provider and model. */
export function ModelChip({ provider, model, names, className }: { provider: string; model: string | null; names?: Record<string, string>; className?: string }) {
  return (
    <Badge className={className} data-testid="model-chip">
      <Cpu aria-hidden />
      {modelLabel(provider, model, names)}
    </Badge>
  );
}

/** "Code: Claude sonnet · Review: Codex default, Claude opus" (D28: which model wrote, which reviewed). */
export function ReviewModelsLine({
  authors,
  reviewers,
  names,
  className,
}: {
  authors: readonly AuthorModel[];
  reviewers: readonly Pick<ReviewerView, 'provider' | 'model' | 'status'>[];
  names?: Record<string, string>;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted', className)} aria-label={t('models.aria')}>
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <span>{t('models.code')}:</span>
        {authors.length ? (
          authors.map((a) => <ModelChip key={`${a.provider}/${a.model ?? ''}`} provider={a.provider} model={a.model} names={names} />)
        ) : (
          <span className="italic">{t('models.unknown')}</span>
        )}
      </span>
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <span>{t('models.review')}:</span>
        {reviewers.map((r, i) => (
          <ModelChip key={i} provider={r.provider} model={r.model} names={names} className={r.status === 'skipped' ? 'line-through opacity-70' : undefined} />
        ))}
      </span>
    </div>
  );
}

const SEVERITY_TONE: Record<ReviewSeverity, BadgeTone> = { blocker: 'danger', major: 'warning', minor: 'neutral', nit: 'neutral', question: 'neutral' };

export function SeverityChip({ severity }: { severity: ReviewSeverity }) {
  return <Badge tone={SEVERITY_TONE[severity]}>{t(`severity.${severity}`)}</Badge>;
}

function location(f: MergedFinding): string | null {
  if (!f.file) return null;
  if (!f.lineStart) return f.file;
  return `${f.file}:${f.lineStart}${f.lineEnd && f.lineEnd !== f.lineStart ? `-${f.lineEnd}` : ''}`;
}

/** The localized notices of how each reviewer got its model, and the providers left out. */
export function reviewerNotices(reviewers: readonly ReviewerView[], names: Record<string, string> = {}): string[] {
  const out: string[] = [];
  for (const r of reviewers) {
    const c = r.choice;
    if (!c) continue;
    const reviewer = modelLabel(r.provider, r.model, names);
    if (c.reason !== 'model') out.push(t(`choice.${c.reason}`, { reviewer }));
    for (const s of c.skipped) {
      const provider = providerName(s.provider, names);
      out.push(s.why === 'limit' ? t('skip.limit', { provider, percent: Math.round(s.usedPercent ?? 0) }) : t(`skip.${s.why}`, { provider }));
    }
  }
  return [...new Set(out)];
}

function FindingRow({ finding, names }: { finding: MergedFinding; names: Record<string, string> }) {
  const where = location(finding);
  const hasMore = Boolean(finding.body || finding.suggestion || finding.foundBy.length > 1);
  const head = (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <SeverityChip severity={finding.severity} />
        {finding.models > 1 && (
          <Badge tone="accent" data-testid="found-by-many">
            {t('foundBy', { count: finding.models })}
          </Badge>
        )}
        <span className="min-w-0 font-medium break-words text-fg">{finding.title}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {where && (
          <span className="inline-flex min-w-0 items-center gap-1 font-mono text-[11px] break-all text-muted">
            <FileCode2 className="size-3 shrink-0" aria-hidden />
            {where}
          </span>
        )}
        {finding.foundBy.map((b) => (
          <ModelChip key={b.reviewer} provider={b.provider} model={b.model} names={names} />
        ))}
      </div>
    </div>
  );
  if (!hasMore) return <li className="px-3 py-2.5 text-sm">{head}</li>;
  return (
    <li className="text-sm">
      <details className="group">
        <summary className="flex min-h-control-md cursor-pointer list-none items-start gap-2 px-3 py-2.5 hover:bg-surface-2/60 [&::-webkit-details-marker]:hidden">{head}</summary>
        <div className="space-y-2 px-3 pb-3">
          {finding.body && (
            <div className="text-sm text-fg/90">
              <Markdown>{finding.body}</Markdown>
            </div>
          )}
          {finding.suggestion && (
            <div className="rounded-lg border border-border bg-surface-2 p-2 text-sm">
              <p className="mb-1 text-xs font-medium text-muted">{t('suggestion')}</p>
              <Markdown>{finding.suggestion}</Markdown>
            </div>
          )}
          {finding.foundBy.length > 1 && (
            <ul className="space-y-1 text-xs text-muted">
              {finding.foundBy.map((b) => (
                <li key={b.reviewer} className="flex flex-wrap items-center gap-1.5">
                  <ModelChip provider={b.provider} model={b.model} names={names} />
                  <SeverityChip severity={b.severity} />
                  <span className="min-w-0 break-words">{b.title}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>
    </li>
  );
}

export interface ReviewFindingsPanelProps {
  review: ReviewView;
  /** provider id → display name (`useProviderNames()`; the capitalized id when missing) */
  names?: Record<string, string>;
  /** link each reviewer to its agent run (default: true) */
  runLinks?: boolean;
  className?: string;
}

/** The merged (or single) review: verdict, models, notices and the ranked findings. */
export function ReviewFindingsPanel({ review, names: given, runLinks = true, className }: ReviewFindingsPanelProps) {
  const names = given ?? {};
  const findings = useMemo(() => rankFindings(review.findings), [review.findings]);
  const counts = severityCounts(findings);
  const notices = reviewerNotices(review.reviewers, names);
  const notOk = review.reviewers.filter((r) => r.status !== 'succeeded');
  const linked = runLinks ? review.reviewers.filter((r) => r.agentRunId) : [];
  return (
    <section aria-label={t('title')} data-testid="review-findings" className={cn('overflow-hidden rounded-xl border border-border bg-surface', className)}>
      <div className="space-y-2 border-b border-border px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <SearchCheck className="size-4 shrink-0 text-muted" aria-hidden />
          <h4 className="text-sm font-semibold text-fg">{t('title')}</h4>
          {review.verdict && <Badge tone={review.verdict === 'approve' ? 'success' : 'warning'}>{t(`verdict.${review.verdict}`)}</Badge>}
          {review.securityRisk && <Badge tone="danger">{t('securityRisk')}</Badge>}
          <span className="text-xs text-muted">{t('findings', { count: findings.length })}</span>
        </div>
        <ReviewModelsLine authors={review.authors} reviewers={review.reviewers} names={names} />
        {findings.length > 0 && (
          <div className="flex flex-wrap gap-1.5" data-testid="severity-counts">
            {REVIEW_SEVERITIES.filter((s) => counts[s] > 0).map((s) => (
              <Badge key={s} tone={SEVERITY_TONE[s]}>
                {t(`severity.${s}`)} · {counts[s]}
              </Badge>
            ))}
          </div>
        )}
        {(notices.length > 0 || notOk.length > 0 || review.judge === 'used' || review.judge === 'unavailable') && (
          <ul className="space-y-0.5 text-xs text-muted" data-testid="review-notices">
            {notices.map((n) => (
              <li key={n}>{n}</li>
            ))}
            {notOk.map((r) => (
              <li key={`s${r.index}`}>
                {modelLabel(r.provider, r.model, names)}: {t(`status.${r.status as 'skipped' | 'blocked' | 'failed'}`)}
              </li>
            ))}
            {(review.judge === 'used' || review.judge === 'unavailable') && <li>{t(`judge.${review.judge}`)}</li>}
          </ul>
        )}
      </div>
      {findings.length ? (
        <>
          <ol className="divide-y divide-border">
            {findings.map((f, i) => (
              <FindingRow key={`${i}-${f.title}`} finding={f} names={names} />
            ))}
          </ol>
          {review.reviewers.length > 1 && <p className="border-t border-border px-3 py-1.5 text-[11px] text-subtle">{t('ranking')}</p>}
        </>
      ) : (
        <p className="px-3 py-2.5 text-sm text-muted">{t('noFindings')}</p>
      )}
      {linked.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-border px-3 py-2 text-xs">
          {linked.map((r) => (
            <Link
              key={r.agentRunId}
              to="/agents/runs/$runId"
              params={{ runId: r.agentRunId! }}
              className="inline-flex min-h-control-sm items-center gap-1 font-medium text-link underline-offset-2 hover:text-link-hover hover:underline pointer-coarse:min-h-control-md"
            >
              {t('openRun', { model: modelLabel(r.provider, r.model, names) })}
              <ArrowUpRight className="size-3.5" aria-hidden />
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
