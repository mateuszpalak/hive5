export const DEFAULT_MASCOT = '/mascots/default.webp';

export const CATALOG_MASCOTS: Readonly<Record<string, string>> = {
  'bug-triager': '🐞',
  'code-reviewer': '🔍',
  implementer: '🛠️',
  'product-discovery': '🧭',
  'qa-tester': '🧪',
  'team-digest': '☀️',
  'tech-planner': '🗺️',
};

export const MASCOT_ART: ReadonlySet<string> = new Set<string>(['bug-triager', 'code-reviewer', 'hive5-guide', 'implementer', 'product-discovery', 'qa-tester', 'team-digest', 'tech-planner']);

const BY_EMOJI = new Map(Object.entries(CATALOG_MASCOTS).map(([slug, emoji]) => [stripVs(emoji), slug]));

function stripVs(s: string): string {
  return s.replace(/️/g, '').trim();
}

export function isImageAvatar(src: string | null | undefined): src is string {
  return !!src && /^(https?:|data:|blob:|\/)/.test(src);
}

export interface ResolvedAvatar {
  image: string | null;
  emoji: string | null;
  mascot: string | null;
}

export function resolveAgentAvatar(avatar: string | null | undefined, slug?: string | null, seed?: string | null): ResolvedAvatar {
  const trimmed = avatar?.trim() || null;
  const src = trimmed && /^bee:\d$/.test(trimmed) ? null : trimmed;
  if (isImageAvatar(src)) return { image: src, emoji: null, mascot: null };
  if (src && stripVs(src) === '🐝') return { image: DEFAULT_MASCOT, emoji: null, mascot: null };
  const bySlug = slug && (CATALOG_MASCOTS[slug] || MASCOT_ART.has(slug)) ? slug : null;
  const byEmoji = src ? (BY_EMOJI.get(stripVs(src)) ?? null) : null;
  const mascot = byEmoji && bySlug && MASCOT_ART.has(bySlug) ? bySlug : src ? byEmoji : bySlug;
  if (!mascot && !src && seed) return { image: DEFAULT_MASCOT, emoji: null, mascot: null };
  if (!mascot) return { image: null, emoji: src, mascot: null };
  if (MASCOT_ART.has(mascot)) return { image: `/mascots/${mascot}.webp`, emoji: null, mascot };
  return { image: DEFAULT_MASCOT, emoji: src ?? CATALOG_MASCOTS[mascot] ?? null, mascot };
}

export type AgentMood = 'idle' | 'thinking' | 'working' | 'typing' | 'waiting' | 'done';
