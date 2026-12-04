/**
 * Plush bee mascots for agents (same felt world as the startup splash).
 *
 * Catalog agents resolve to `/mascots/<slug>.webp` once that art exists (list it in MASCOT_ART);
 * until then they show the shared placeholder bee with their emoji as a small "prop" badge.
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

/** D71: the default plush bees (a scarf, a beanie, a bow tie, headphones, a satchel, a bandana) for agents without an avatar */
export const DEFAULT_MASCOT_VARIANTS = 6;

/** `/mascots/default-<1..6>.webp`, picked from a stable seed (the agent's slug, else its name) */
export function defaultMascotFor(seed: string): string {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `/mascots/default-${(h % DEFAULT_MASCOT_VARIANTS) + 1}.webp`;
}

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
 * or by its catalog emoji; many lists carry no slug) gets its mascot; 🐝 is the plush bee itself;
 * anything else stays an emoji.
 */
export function resolveAgentAvatar(avatar: string | null | undefined, slug?: string | null, seed?: string | null): ResolvedAvatar {
  const src = avatar?.trim() || null;
  if (isImageAvatar(src)) return { image: src, emoji: null, mascot: null };
  if (src && stripVs(src) === '🐝') return { image: DEFAULT_MASCOT, emoji: null, mascot: null };
  const mascot = src ? (BY_EMOJI.get(stripVs(src)) ?? null) : slug && CATALOG_MASCOTS[slug] ? slug : null;
  // D71: no avatar at all: one of the default plush bees, always the same one for the agent
  if (!mascot && !src && seed) return { image: defaultMascotFor(seed), emoji: null, mascot: null };
  if (!mascot) return { image: null, emoji: src, mascot: null };
  if (MASCOT_ART.has(mascot)) return { image: `/mascots/${mascot}.webp`, emoji: null, mascot };
  return { image: DEFAULT_MASCOT, emoji: src ?? CATALOG_MASCOTS[mascot] ?? null, mascot };
}

/** W2: what an agent's plush bee is doing (see lib/agent-mood.ts for how it follows the agent) */
export type AgentMood = 'idle' | 'thinking' | 'working' | 'typing' | 'waiting' | 'done';

/**
 * W2. Where each mascot's eyes and back wing sit, as % of the square image: [cx, cy, rx, ry] per eye
 * (an eyelid overlay blinks over it) and [x, y] of the wing root (a small organza wing flutters there,
 * behind the body). Measured on the 256 px art; an image without a rig only gets the body motion.
 */
export interface MascotRig {
  eyes: readonly (readonly [number, number, number, number])[];
  wing: readonly [number, number];
}

const RIGS: Readonly<Record<string, MascotRig>> = {
  default: {
    eyes: [
      [65.6, 55.9, 7.0, 7.0],
      [79.7, 53.9, 3.5, 5.9],
    ],
    wing: [14, 38],
  },
  'bug-triager': {
    eyes: [
      [53.1, 53.5, 8.2, 7.8],
      [72.7, 48.4, 4.3, 6.2],
    ],
    wing: [16, 60],
  },
  'code-reviewer': {
    eyes: [
      [65.2, 46.1, 5.9, 6.2],
      [79.7, 43.4, 3.9, 5.5],
    ],
    wing: [20, 28],
  },
  implementer: {
    eyes: [
      [55.9, 48.0, 7.8, 7.4],
      [73.0, 46.1, 3.9, 5.9],
    ],
    wing: [16, 62],
  },
  'product-discovery': {
    eyes: [
      [67.6, 46.5, 7.0, 6.6],
      [83.2, 44.1, 3.1, 5.5],
    ],
    wing: [15, 52],
  },
  'qa-tester': {
    eyes: [
      [54.3, 51.6, 7.8, 7.0],
      [73.4, 47.3, 4.3, 5.9],
    ],
    wing: [15, 60],
  },
  'team-digest': {
    eyes: [
      [61.7, 50.8, 7.4, 7.0],
      [80.9, 47.3, 3.9, 6.6],
    ],
    wing: [13, 50],
  },
  'tech-planner': {
    eyes: [
      [69.5, 48.0, 7.8, 7.4],
      [87.1, 44.5, 3.9, 6.6],
    ],
    wing: [17, 32],
  },
};

/** the rig of a resolved mascot image (`/mascots/<slug>.webp`), or null for any other image */
export function mascotRig(image: string | null | undefined): MascotRig | null {
  const m = image ? /^\/mascots\/([a-z0-9-]+)\.webp$/.exec(image) : null;
  return (m && RIGS[m[1]!]) ?? null;
}
