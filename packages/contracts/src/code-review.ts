import { z } from 'zod';

/**
 * PLQ-537 / D52: code review with another model than the one that wrote the code.
 *
 * A reviewer is either a concrete provider (+ model) or "different from the author", resolved per
 * run from the payer's accounts and limits. The agent setting (`Agent.reviewModels`) is the
 * default; a workflow step's `reviewers` overrides it; an explicit run provider / model overrides
 * both (PLQ-539).
 */

/** At most this many reviewers per review (several reviewers land with PLQ-541). */
export const MAX_REVIEWERS = 3;

export const reviewerSpecSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('model'),
    provider: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
    /** absent: the provider's recommended (first) model */
    model: z.string().trim().min(1).max(80).optional(),
  }),
  z.object({ kind: z.literal('different_from_author') }),
]);
export type ReviewerSpec = z.infer<typeof reviewerSpecSchema>;

export const reviewerSpecsSchema = z.array(reviewerSpecSchema).max(MAX_REVIEWERS);

/** A provider and model that wrote (part of) the code under review. */
export const authorModelSchema = z.object({ provider: z.string().trim().min(1).max(40), model: z.string().trim().max(80).nullable() });
export type AuthorModel = z.infer<typeof authorModelSchema>;

/**
 * Why the reviewer got its model:
 * - `model`: a concrete choice (no fallback: a missing account or a used-up limit blocks the run, D9)
 * - `other_provider`: another provider than every author
 * - `other_model`: no other provider is usable; another model of an author's provider
 * - `same_model`: only the author's model is usable
 * - `author_unknown`: nobody recorded which model wrote the code; the agent's own model
 * - `none_available`: no provider is usable for the payer; the agent's own model (the run then
 *   blocks on the payer check with "Hand off…", D9)
 */
export type ReviewerChoiceReason = 'model' | 'other_provider' | 'other_model' | 'same_model' | 'author_unknown' | 'none_available';

/** A provider left out of the automatic choice. */
export interface ReviewerSkip {
  provider: string;
  why: 'limit' | 'no_account' | 'unavailable';
  /** `limit`: the window at or above the pause threshold */
  window?: string;
  usedPercent?: number;
}

/** The resolved reviewer of one run (stored in the run context as `reviewer`). */
export interface ReviewerChoice {
  spec: ReviewerSpec;
  provider: string;
  /** null: the provider's recommended model */
  model: string | null;
  reason: ReviewerChoiceReason;
  authors: AuthorModel[];
  skipped: ReviewerSkip[];
}

/** One provider the payer could review with, as the server sees it before the run. */
export interface ReviewerCandidate {
  id: string;
  /** model ids in the provider's order (first = recommended) */
  models: string[];
  /** set: not usable for the automatic choice */
  skip?: ReviewerSkip;
}

/** The provider's model an author used (null = unrecorded: the provider's first model). */
function authoredModels(authors: AuthorModel[], provider: string, models: string[]): Set<string> {
  const out = new Set<string>();
  for (const a of authors) if (a.provider === provider) out.add(a.model ?? models[0] ?? '');
  return out;
}

/**
 * D52: pick the reviewer's provider and model. Pure: the caller supplies the candidates (provider
 * plugins with the payer's account and limit already checked) and the agent's own model.
 *
 * "Different from the author": another provider first, then another model of an author's
 * provider, then the author's model; providers at or above 95 % of the payer's limit, or without
 * an account, are skipped (and reported). The agent's own provider is preferred within each step.
 */
export function chooseReviewer(input: {
  spec: ReviewerSpec;
  authors: AuthorModel[];
  agent: { provider: string; model: string };
  candidates: ReviewerCandidate[];
  /**
   * PLQ-541: models other reviewers of the same review already use. "Different from the author"
   * avoids them too when it can; when that leaves only fallbacks, the rule ignores them.
   */
  taken?: AuthorModel[];
}): ReviewerChoice {
  const taken = input.taken ?? [];
  if (input.spec.kind === 'model' || !taken.length) return pickReviewer(input);
  const real = dedupeAuthors(input.authors);
  const avoiding = pickReviewer({ ...input, authors: [...real, ...taken] });
  if (avoiding.reason === 'other_provider' || avoiding.reason === 'other_model') {
    return { ...avoiding, authors: real, reason: real.length ? avoiding.reason : 'author_unknown' };
  }
  return pickReviewer(input);
}

function pickReviewer(input: { spec: ReviewerSpec; authors: AuthorModel[]; agent: { provider: string; model: string }; candidates: ReviewerCandidate[] }): ReviewerChoice {
  const { spec, agent } = input;
  const authors = dedupeAuthors(input.authors);
  const skipped = input.candidates.flatMap((c) => (c.skip ? [c.skip] : []));
  const base = { spec, authors, skipped };
  if (spec.kind === 'model') return { ...base, skipped: [], provider: spec.provider, model: spec.model ?? (spec.provider === agent.provider ? agent.model : null), reason: 'model' };
  // the agent's own provider first, then the server's order
  const usable = input.candidates.filter((c) => !c.skip).sort((a, b) => Number(b.id === agent.provider) - Number(a.id === agent.provider));
  const modelsOf = (c: ReviewerCandidate): string[] => (c.id === agent.provider ? [agent.model, ...c.models.filter((m) => m !== agent.model)] : c.models);
  const firstModel = (c: ReviewerCandidate): string | null => modelsOf(c)[0] ?? null;
  if (!usable.length) return { ...base, provider: agent.provider, model: agent.model, reason: 'none_available' };
  if (!authors.length) {
    const c = usable[0]!;
    return { ...base, provider: c.id, model: firstModel(c), reason: 'author_unknown' };
  }
  const authorProviders = new Set(authors.map((a) => a.provider));
  const other = usable.find((c) => !authorProviders.has(c.id));
  if (other) return { ...base, provider: other.id, model: firstModel(other), reason: 'other_provider' };
  for (const c of usable) {
    const used = authoredModels(authors, c.id, c.models);
    const model = modelsOf(c).find((m) => !used.has(m));
    if (model) return { ...base, provider: c.id, model, reason: 'other_model' };
  }
  const c = usable[0]!;
  return { ...base, provider: c.id, model: authors.find((a) => a.provider === c.id)?.model ?? firstModel(c), reason: 'same_model' };
}

function dedupeAuthors(authors: AuthorModel[]): AuthorModel[] {
  const seen = new Set<string>();
  const out: AuthorModel[] = [];
  for (const a of authors) {
    const key = `${a.provider}\u0000${a.model ?? ''}`;
    if (!a.provider || seen.has(key)) continue;
    seen.add(key);
    out.push({ provider: a.provider, model: a.model ?? null });
  }
  return out;
}

/** "Claude sonnet" style label (`names`: provider id → display name). */
export function reviewerModelLabel(provider: string, model: string | null, names: Record<string, string> = {}): string {
  const name = names[provider] ?? provider;
  return model ? `${name} ${model}` : name;
}

/**
 * English notice for logs and the run transcript (the UI renders its own, localized text from the
 * structured choice). Null when there is nothing to tell beyond the model itself.
 */
export function reviewerNotice(choice: ReviewerChoice, names: Record<string, string> = {}): string {
  const label = (p: string, m: string | null) => reviewerModelLabel(p, m, names);
  const authors = choice.authors.map((a) => label(a.provider, a.model)).join(', ');
  const reviewer = label(choice.provider, choice.model);
  const skipped = choice.skipped.map((s) =>
    s.why === 'limit'
      ? `${names[s.provider] ?? s.provider} skipped: the limit is at ${Math.round(s.usedPercent ?? 0)}%${s.window ? ` (${s.window})` : ''}.`
      : s.why === 'no_account'
        ? `${names[s.provider] ?? s.provider} skipped: no connected account.`
        : `${names[s.provider] ?? s.provider} skipped: not available.`,
  );
  const head = ((): string => {
    switch (choice.reason) {
      case 'model':
        return `Review with ${reviewer} (chosen in the settings).`;
      case 'other_provider':
        return `Review with ${reviewer}; the code was written with ${authors}.`;
      case 'other_model':
        return `No other provider is available; review with another model of the same provider: ${reviewer} (the code was written with ${authors}).`;
      case 'same_model':
        return `Only one model is available; the review uses the same model as the author: ${reviewer}.`;
      case 'author_unknown':
        return `The model that wrote the code is unknown; review with ${reviewer}.`;
      case 'none_available':
        return `No provider is available for an automatic choice; review with the agent's model ${reviewer}.`;
    }
  })();
  return [head, ...skipped].join(' ');
}
