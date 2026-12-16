import { REVIEWER_CHOICE_REASONS, REVIEWER_SKIP_REASONS, reviewerSpecSchema, type AuthorModel, type ReviewerChoice, type ReviewerSkip } from './code-review.ts';
import { mergeReviews, parseFindings, REVIEW_SEVERITIES, type MergedFinding, type MergedReview, type ReviewerResult, type ReviewSeverity } from './code-review-merge.ts';

export interface ReviewerView {
  index: number;
  provider: string;
  model: string | null;
  status: ReviewerResult['status'];
  agentRunId: string | null;
  findings: number;
  choice: ReviewerChoice | null;
  error: string | null;
}

export interface ReviewView {
  verdict: 'approve' | 'request_changes' | null;
  securityRisk: boolean;
  findings: MergedFinding[];
  reviewers: ReviewerView[];
  authors: AuthorModel[];
  judge: MergedReview['judge'] | null;
}

const SEVERITY_ORDER: Record<ReviewSeverity, number> = Object.fromEntries(REVIEW_SEVERITIES.map((s, i) => [s, i])) as Record<ReviewSeverity, number>;

export function rankFindings<T extends Pick<MergedFinding, 'severity' | 'models'>>(findings: readonly T[]): T[] {
  return findings
    .map((f, i) => ({ f, i }))
    .sort((a, b) => SEVERITY_ORDER[a.f.severity] - SEVERITY_ORDER[b.f.severity] || b.f.models - a.f.models || a.i - b.i)
    .map((x) => x.f);
}

export function severityCounts(findings: readonly Pick<MergedFinding, 'severity'>[]): Record<ReviewSeverity, number> {
  const out = Object.fromEntries(REVIEW_SEVERITIES.map((s) => [s, 0])) as Record<ReviewSeverity, number>;
  for (const f of findings) out[f.severity] += 1;
  return out;
}

export function lastJsonBlock(text: string): Record<string, unknown> | null {
  const asObject = (raw: string): Record<string, unknown> | null => {
    try {
      const v = JSON.parse(raw) as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const blocks = [...text.matchAll(/```(?:json|JSON)?\s*\n([\s\S]*?)```/g)];
  for (let i = blocks.length - 1; i >= 0; i--) {
    const v = asObject(blocks[i]![1]!.trim());
    if (v) return v;
  }
  const trimmed = text.trim();
  const brace = trimmed.lastIndexOf('\n{');
  return trimmed.endsWith('}') && brace >= 0 ? asObject(trimmed.slice(brace + 1)) : null;
}

const str = (v: unknown, max = 200): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const verdictOf = (v: unknown): ReviewView['verdict'] => (v === 'approve' || v === 'request_changes' ? v : null);

function authorsOf(raw: unknown): AuthorModel[] {
  if (!Array.isArray(raw)) return [];
  const out: AuthorModel[] = [];
  for (const a of raw) {
    const provider = isObj(a) ? str(a['provider'], 40) : null;
    if (provider && out.length < 20) out.push({ provider, model: str((a as Record<string, unknown>)['model'], 80) });
  }
  return out;
}

function skipOf(raw: unknown): ReviewerSkip | null {
  if (!isObj(raw)) return null;
  const provider = str(raw['provider'], 40);
  const why = REVIEWER_SKIP_REASONS.find((r) => r === raw['why']);
  if (!provider || !why) return null;
  const window = str(raw['window'], 40);
  const usedPercent = typeof raw['usedPercent'] === 'number' ? raw['usedPercent'] : null;
  return { provider, why, ...(window ? { window } : {}), ...(usedPercent !== null ? { usedPercent } : {}) };
}

function choiceOf(raw: unknown): ReviewerChoice | null {
  if (!isObj(raw)) return null;
  const provider = str(raw['provider'], 40);
  const spec = reviewerSpecSchema.safeParse(raw['spec']);
  const reason = REVIEWER_CHOICE_REASONS.find((r) => r === raw['reason']);
  if (!provider || !spec.success || !reason) return null;
  return {
    spec: spec.data,
    provider,
    model: str(raw['model'], 80),
    reason,
    authors: authorsOf(raw['authors']),
    skipped: Array.isArray(raw['skipped']) ? raw['skipped'].flatMap((s) => skipOf(s) ?? []) : [],
  };
}

const STATUSES: readonly ReviewerResult['status'][] = ['succeeded', 'blocked', 'failed', 'skipped'];

function mergedFindingsOf(raw: unknown): MergedFinding[] {
  if (!Array.isArray(raw)) return [];
  const out: MergedFinding[] = [];
  for (const item of raw.slice(0, 100)) {
    const f = parseFindings([item])[0];
    if (!f || !isObj(item)) continue;
    const foundBy = (Array.isArray(item['foundBy']) ? item['foundBy'] : [])
      .filter(isObj)
      .slice(0, 10)
      .map((b) => ({
        reviewer: typeof b['reviewer'] === 'number' ? b['reviewer'] : 0,
        provider: str(b['provider'], 40) ?? '?',
        model: str(b['model'], 80),
        severity: (REVIEW_SEVERITIES as readonly string[]).includes(String(b['severity'])) ? (b['severity'] as ReviewSeverity) : f.severity,
        title: str(b['title'], 300) ?? f.title,
      }));
    const models = typeof item['models'] === 'number' && item['models'] > 0 ? Math.floor(item['models']) : Math.max(1, new Set(foundBy.map((b) => b.reviewer)).size);
    out.push({ ...f, foundBy, models });
  }
  return out;
}

function singleView(input: { provider: string; model: string | null; agentRunId: string | null; fields: Record<string, unknown>; choice: ReviewerChoice | null; authors: AuthorModel[] }): ReviewView {
  const findings = parseFindings(input.fields['findings']);
  const result: ReviewerResult = {
    index: 0,
    provider: input.provider,
    model: input.model,
    status: 'succeeded',
    findings,
    verdict: verdictOf(input.fields['verdict']),
    securityRisk: input.fields['securityRisk'] === true,
  };
  const merged = mergeReviews([result]);
  return {
    verdict: verdictOf(input.fields['verdict']),
    securityRisk: input.fields['securityRisk'] === true,
    findings: merged.findings,
    reviewers: [{ index: 0, provider: input.provider, model: input.model, status: 'succeeded', agentRunId: input.agentRunId, findings: findings.length, choice: input.choice, error: null }],
    authors: input.authors.length ? input.authors : (input.choice?.authors ?? []),
    judge: null,
  };
}

export function reviewViewOfStepOutput(output: Record<string, unknown> | null | undefined): ReviewView | null {
  if (!output) return null;
  if (Array.isArray(output['reviewers']) && Array.isArray(output['findings'])) {
    const reviewers: ReviewerView[] = output['reviewers'].filter(isObj).map((r, i) => ({
      index: typeof r['index'] === 'number' ? r['index'] : i,
      provider: str(r['provider'], 40) ?? '?',
      model: str(r['model'], 80),
      status: STATUSES.includes(r['status'] as ReviewerResult['status']) ? (r['status'] as ReviewerResult['status']) : 'failed',
      agentRunId: str(r['agentRunId'], 80),
      findings: typeof r['findings'] === 'number' ? r['findings'] : 0,
      choice: choiceOf(r['reviewer']),
      error: str(r['error'], 2000),
    }));
    return {
      verdict: verdictOf(output['verdict']),
      securityRisk: output['securityRisk'] === true,
      findings: rankFindings(mergedFindingsOf(output['findings'])),
      reviewers,
      authors: authorsOf(output['authors']),
      judge: output['judge'] === 'used' || output['judge'] === 'unavailable' || output['judge'] === 'not_needed' ? output['judge'] : null,
    };
  }
  const choice = choiceOf(output['reviewer']);
  if (!choice && !Array.isArray(output['findings'])) return null;
  return singleView({
    provider: str(output['provider'], 40) ?? choice?.provider ?? '?',
    model: str(output['provider'], 40) ? str(output['model'], 80) : (choice?.model ?? null),
    agentRunId: str(output['agentRunId'], 80),
    fields: output,
    choice,
    authors: [],
  });
}

export function reviewViewOfRun(run: { id: string; provider: string; model: string | null; context: object | null | undefined; result: string | null }): ReviewView | null {
  const ctx = (run.context ?? {}) as Record<string, unknown>;
  const choice = choiceOf(ctx['reviewer']);
  const fields = run.result && (choice || run.result.includes('findings')) ? (lastJsonBlock(run.result) ?? {}) : {};
  if (!choice && !Array.isArray(fields['findings'])) return null;
  return singleView({ provider: run.provider, model: run.model, agentRunId: run.id, fields, choice, authors: authorsOf(ctx['authorModels']) });
}

export interface RunReviewLine {
  provider: string;
  model: string | null;
  authors: AuthorModel[];
  reason: ReviewerChoice['reason'] | null;
  verdict: ReviewView['verdict'];
  securityRisk: boolean;
  findings: number;
  blockers: number;
  majors: number;
  workflowRunId: string | null;
}

export function reviewLineOfRun(run: Parameters<typeof reviewViewOfRun>[0]): RunReviewLine | null {
  const view = reviewViewOfRun(run);
  if (!view) return null;
  const counts = severityCounts(view.findings);
  const ctx = (run.context ?? {}) as Record<string, unknown>;
  return {
    provider: run.provider,
    model: run.model,
    authors: view.authors,
    reason: view.reviewers[0]?.choice?.reason ?? null,
    verdict: view.verdict,
    securityRisk: view.securityRisk,
    findings: view.findings.length,
    blockers: counts.blocker,
    majors: counts.major,
    workflowRunId: str(ctx['workflowRunId'], 80),
  };
}
