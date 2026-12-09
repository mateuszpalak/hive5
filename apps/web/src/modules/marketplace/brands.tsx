import type { CSSProperties } from 'react';
import { cn } from '@/ui';
import { LOGOS, type Logo, type LogoKey, type LogoPath } from './logos/data';
import type { CatalogKind } from './types';

/**
 * Real logos of the tools and vendors marketplace items stand for (vendored SVGs, see logos/LOGOS.md).
 * The single source for brand marks: the marketplace and Settings both read it.
 */

/** Lookup aliases on top of the logo keys (manifest icon names, vendor names). */
const ALIASES: Record<string, LogoKey> = { codex: 'openai', golang: 'go' };

/**
 * Catalog items that stand for a real product, by `kind/slug`. The slug is the item's stable key,
 * so its emoji or icon name can change freely. Apps and providers also fall back to their own slug
 * (a plugin named "notion" gets the Notion mark), see `findItemBrand`.
 */
export const CATALOG_BRANDS: Record<string, LogoKey> = {
  'provider/claude': 'claude',
  'provider/codex': 'openai',
  'app/github': 'github',
  'app/linear': 'linear',
  'app/sentry': 'sentry',
  'app/tailscale': 'tailscale',
  'guideline/git-pr': 'git',
  'guideline/go': 'go',
  'guideline/python': 'python',
  'guideline/ruby': 'ruby',
  'guideline/rust': 'rust',
  'guideline/typescript': 'typescript',
};

export type Brand =
  | { kind: 'svg'; key: LogoKey; title: string; /** the first path, for single-colour renderers */ path: string; paths: LogoPath[]; viewBox: string; hex: string; dark?: string }
  /** a lettered tile in the brand colour, for brands without a vendored mark (none at the moment) */
  | { kind: 'mono'; title: string; text: string; hex: string };

function toBrand(key: LogoKey): Brand {
  const logo: Logo = LOGOS[key];
  return { kind: 'svg', key, title: logo.title, path: logo.paths[0]!.d, paths: logo.paths, viewBox: logo.viewBox, hex: logo.hex.replace('#', ''), ...(logo.dark ? { dark: logo.dark } : {}) };
}

function lookup(raw: string | null | undefined): LogoKey | null {
  const key = raw?.toLowerCase();
  if (!key) return null;
  if (key in LOGOS) return key as LogoKey;
  return ALIASES[key] ?? null;
}

/** The first key (slug, manifest icon name, vendor) that names a known brand. */
export function findBrand(...keys: (string | null | undefined)[]): Brand | null {
  for (const raw of keys) {
    const key = lookup(raw);
    if (key) return toBrand(key);
  }
  return null;
}

/** The brand of a marketplace item: the curated `kind/slug` map, then (apps/providers) the slug or icon name. */
export function findItemBrand(kind: CatalogKind, slug: string | null | undefined, icon?: string | null): Brand | null {
  const curated = slug ? CATALOG_BRANDS[`${kind}/${slug}`] : undefined;
  if (curated) return toBrand(curated);
  return kind === 'app' || kind === 'provider' ? findBrand(slug, icon) : null;
}

/**
 * The bare mark. `tone="white"` (default, the original API) draws it white for a tile filled with the
 * brand colour; `tone="brand"` draws it in the brand colour for a neutral tile, flipping dark marks
 * to the foreground in dark mode.
 */
export function BrandGlyph({ brand, tone = 'white', className }: { brand: Brand; tone?: 'white' | 'brand'; className?: string }) {
  if (brand.kind === 'mono') {
    return (
      <span
        className={cn('font-semibold tracking-tight [font-size:0.8em]', tone === 'white' ? 'text-white' : 'text-(--brand) dark:text-(--brand-dark)', className)}
        style={tone === 'brand' ? brandVars(brand) : undefined}
      >
        {brand.text}
      </span>
    );
  }
  const white = tone === 'white';
  return (
    <svg
      viewBox={brand.viewBox}
      role="img"
      aria-label={brand.title}
      className={cn(!white && 'text-(--brand) dark:text-(--brand-dark)', className)}
      style={white ? undefined : brandVars(brand)}
      fill={white ? '#fff' : 'currentColor'}
    >
      {brand.paths.map((p, i) => (
        <path key={i} d={p.d} {...(!white && p.fill ? { fill: p.fill } : {})} />
      ))}
    </svg>
  );
}

function brandVars(brand: Brand): CSSProperties {
  const light = `#${brand.hex}`;
  const dark = brand.kind === 'svg' && brand.dark ? (brand.dark === 'fg' ? 'var(--color-fg)' : brand.dark) : light;
  return { '--brand': light, '--brand-dark': dark } as CSSProperties;
}

const TILE = {
  sm: 'size-8 rounded-lg [&>svg]:size-4',
  md: 'size-11 rounded-xl [&>svg]:size-6',
  lg: 'size-14 rounded-2xl [&>svg]:size-8',
} as const;

/** The logo in its brand colour on a neutral tile that works in both themes. */
export function BrandTile({ brand, size = 'md', className }: { brand: Brand; size?: keyof typeof TILE; className?: string }) {
  return (
    <span aria-hidden className={cn('grid shrink-0 place-items-center border border-border bg-surface dark:bg-surface-2', TILE[size], className)}>
      <BrandGlyph brand={brand} tone="brand" />
    </span>
  );
}
