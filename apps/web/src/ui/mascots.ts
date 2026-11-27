/**
 * Plush bee mascots for agents (same felt world as the startup splash).
 *
 * Catalog agents resolve to `/mascots/<slug>.webp` once that art exists (list it in MASCOT_ART);
 * until then they show the shared placeholder bee with their emoji as a small „prop” badge.
 * The full list of files and the art brief live in `public/mascots/README.md`.
 */

export const DEFAULT_MASCOT = '/mascots/default.webp';

/** Catalog agent slug → the emoji it ships with (manifest `agent.avatar`). */
export const CATALOG_MASCOTS: Readonly<Record<string, string>> = {
  'bug-triager': '🐞',
  'code-reviewer': '🔍',
  implementer: '🛠️',
  'product-discovery': '🧭',
  'qa-tester': '🧪',
  'team-digest': '☀️',
  'tech-planner': '🗺️',
};

/** Slugs that already have dedicated art in `public/mascots/<slug>.webp`. Add a slug here when its file lands. */
export const MASCOT_ART: ReadonlySet<string> = new Set<string>(['bug-triager', 'code-reviewer', 'implementer', 'product-discovery', 'qa-tester', 'team-digest', 'tech-planner']);

const BY_EMOJI = new Map(Object.entries(CATALOG_MASCOTS).map(([slug, emoji]) => [stripVs(emoji), slug]));

function stripVs(s: string): string {
  return s.replace(/️/g, '').trim();
}

export function isImageAvatar(src: string | null | undefined): src is string {
  return !!src && /^(https?:|data:|blob:|\/)/.test(src);
}

export interface ResolvedAvatar {
  /** image to show (a URL avatar, dedicated mascot art or the placeholder bee) */
  image: string | null;
  /** emoji shown on its own, or as a prop badge next to the placeholder bee */
  emoji: string | null;
  /** catalog slug the agent was matched to, if any */
  mascot: string | null;
}

/**
 * How an agent avatar renders. A URL wins; a catalog agent (matched by slug when its avatar is empty,
 * or by its catalog emoji — many lists carry no slug) gets its mascot; 🐝 is the plush bee itself;
 * anything else stays an emoji.
 */
export function resolveAgentAvatar(avatar: string | null | undefined, slug?: string | null): ResolvedAvatar {
  const src = avatar?.trim() || null;
  if (isImageAvatar(src)) return { image: src, emoji: null, mascot: null };
  if (src && stripVs(src) === '🐝') return { image: DEFAULT_MASCOT, emoji: null, mascot: null };
  const mascot = src ? (BY_EMOJI.get(stripVs(src)) ?? null) : slug && CATALOG_MASCOTS[slug] ? slug : null;
  if (!mascot) return { image: null, emoji: src, mascot: null };
  if (MASCOT_ART.has(mascot)) return { image: `/mascots/${mascot}.webp`, emoji: null, mascot };
  return { image: DEFAULT_MASCOT, emoji: src ?? CATALOG_MASCOTS[mascot] ?? null, mascot };
}
