import { z } from 'zod';

export const MAX_REVIEWERS = 3;

export const reviewerSpecSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('model'),
    provider: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
    model: z.string().trim().min(1).max(80).optional(),
  }),
  z.object({ kind: z.literal('different_from_author') }),
]);
export type ReviewerSpec = z.infer<typeof reviewerSpecSchema>;

export const reviewerSpecsSchema = z.array(reviewerSpecSchema).max(MAX_REVIEWERS);

export const authorModelSchema = z.object({ provider: z.string().trim().min(1).max(40), model: z.string().trim().max(80).nullable() });
export type AuthorModel = z.infer<typeof authorModelSchema>;

export const REVIEWER_CHOICE_REASONS = ['model', 'other_provider', 'other_model', 'same_model', 'author_unknown', 'none_available'] as const;
export type ReviewerChoiceReason = (typeof REVIEWER_CHOICE_REASONS)[number];

export const REVIEWER_SKIP_REASONS = ['limit', 'no_account', 'unavailable'] as const;

export interface ReviewerSkip {
  provider: string;
  why: (typeof REVIEWER_SKIP_REASONS)[number];
  window?: string;
  usedPercent?: number;
}

export interface ReviewerChoice {
  spec: ReviewerSpec;
  provider: string;
  model: string | null;
  reason: ReviewerChoiceReason;
  authors: AuthorModel[];
  skipped: ReviewerSkip[];
}

export interface ReviewerCandidate {
  id: string;
  models: string[];
  skip?: ReviewerSkip;
}

function authoredModels(authors: AuthorModel[], provider: string, models: string[]): Set<string> {
  const out = new Set<string>();
  for (const a of authors) if (a.provider === provider) out.add(a.model ?? models[0] ?? '');
  return out;
}

export function chooseReviewer(input: {
  spec: ReviewerSpec;
  authors: AuthorModel[];
  agent: { provider: string; model: string };
  candidates: ReviewerCandidate[];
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

export function reviewerModelLabel(provider: string, model: string | null, names: Record<string, string> = {}): string {
  const name = names[provider] ?? provider;
  return model ? `${name} ${model}` : name;
}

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
