import type { AuthorModel, ReviewerChoice } from './code-review.ts';
import { mergeReviews, parseFindings, REVIEW_SEVERITIES, type MergedFinding, type MergedReview, type ReviewerResult, type ReviewSeverity } from './code-review-merge.ts';

/**
 * PLQ-542 (D52, D28): one shape for showing a code review with its models, whatever produced it:
 * a multi-model workflow step (merged findings), a single reviewer step or one agent run (chat,
 * automation). Pure; reads untrusted agent output defensively (agent output is data).
 */

/** A reviewer as the UI shows it. */
export interface ReviewerView {
  /** 0-based position in the step's reviewer list */
  index: number;
  provider: string;
  model: string | null;
  status: ReviewerResult['status'];
  agentRunId: string | null;
  /** how many findings it reported (before merging) */
  findings: number;
  /** how its model was chosen ("different from the author" notices) */
  choice: ReviewerChoice | null;
  error: string | null;
}

export interface ReviewView {
  verdict: 'approve' | 'request_changes' | null;
  securityRisk: boolean;
  /** ranked: severity first, then the number of models (D52) */
  findings: MergedFinding[];
  reviewers: ReviewerView[];
  /** the models that wrote the code under review (empty: unknown) */
  authors: AuthorModel[];
  /** multi-model reviews only: how unclear pairs were matched */
  judge: MergedReview['judge'] | null;
}

const SEVERITY_ORDER: Record<ReviewSeverity, number> = Object.fromEntries(REVIEW_SEVERITIES.map((s, i) => [s, i])) as Record<ReviewSeverity, number>;

/** D52 ranking: severity first, then the number of models that found it (stable otherwise). */
export function rankFindings<T extends Pick<MergedFinding, 'severity' | 'models'>>(findings: readonly T[]): T[] {
  return findings
    .map((f, i) => ({ f, i }))
    .sort((a, b) => SEVERITY_ORDER[a.f.severity] - SEVERITY_ORDER[b.f.severity] || b.f.models - a.f.models || a.i - b.i)
    .map((x) => x.f);
}

/** How many findings of each severity. */
export function severityCounts(findings: readonly Pick<MergedFinding, 'severity'>[]): Record<ReviewSeverity, number> {
  const out = Object.fromEntries(REVIEW_SEVERITIES.map((s) => [s, 0])) as Record<ReviewSeverity, number>;
  for (const f of findings) out[f.severity] += 1;
  return out;
}

/** The last ```json block of an answer (the reviewer's verdict and findings), else a trailing `{…}`. */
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

function choiceOf(raw: unknown): ReviewerChoice | null {
  if (!isObj(raw) || !str(raw['provider'], 40) || typeof raw['reason'] !== 'string') return null;
  return {
    ...(raw as unknown as ReviewerChoice),
    model: str(raw['model'], 80),
    authors: authorsOf(raw['authors']),
    skipped: Array.isArray(raw['skipped']) ? (raw['skipped'].filter((s) => isObj(s) && typeof s['provider'] === 'string') as ReviewerChoice['skipped']) : [],
  };
}

const STATUSES: readonly ReviewerResult['status'][] = ['succeeded', 'blocked', 'failed', 'skipped'];

/** Merged findings as stored in a step output (server-made, still checked: it passed through JSON). */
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

/** One reviewer's own answer as a view (its findings ranked; one model each). */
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

/**
 * The review in a workflow agent step's output, or null when the step is no review: a multi-model
 * review (PLQ-541: `findings` + `reviewers`) or a single reviewer (PLQ-540: `reviewer`, or a
 * `findings` list in its JSON block).
 */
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

/**
 * The review one agent run produced (chat, automation, a reviewer child run), or null when the run
 * is no review: it has a reviewer choice (D52) or its answer ends with a `findings` list.
 */
export function reviewViewOfRun(run: { id: string; provider: string; model: string | null; context: object | null | undefined; result: string | null }): ReviewView | null {
  const ctx = (run.context ?? {}) as Record<string, unknown>;
  const choice = choiceOf(ctx['reviewer']);
  const fields = run.result && (choice || run.result.includes('findings')) ? (lastJsonBlock(run.result) ?? {}) : {};
  if (!choice && !Array.isArray(fields['findings'])) return null;
  return singleView({ provider: run.provider, model: run.model, agentRunId: run.id, fields, choice, authors: authorsOf(ctx['authorModels']) });
}

/** A short line of a run's review (chat cards): which models and how many findings. */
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
  /** a reviewer of a multi-model workflow step: the merged findings live on that run */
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
