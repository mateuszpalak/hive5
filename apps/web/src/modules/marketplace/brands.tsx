import type { CSSProperties } from 'react';
import { cn } from '@/ui';
import { LOGOS, type Logo, type LogoKey, type LogoPath } from './logos/data';
import type { CatalogKind } from './types';

const ALIASES: Record<string, LogoKey> = { codex: 'openai', golang: 'go' };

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
  { kind: 'svg'; key: LogoKey; title: string; path: string; paths: LogoPath[]; viewBox: string; hex: string; dark?: string } | { kind: 'mono'; title: string; text: string; hex: string };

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

export function findBrand(...keys: (string | null | undefined)[]): Brand | null {
  for (const raw of keys) {
    const key = lookup(raw);
    if (key) return toBrand(key);
  }
  return null;
}

export function findItemBrand(kind: CatalogKind, slug: string | null | undefined, icon?: string | null): Brand | null {
  const curated = slug ? CATALOG_BRANDS[`${kind}/${slug}`] : undefined;
  if (curated) return toBrand(curated);
  return kind === 'app' || kind === 'provider' ? findBrand(slug, icon) : null;
}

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
  xs: 'size-6 rounded-sm [&>svg]:size-3.5',
  sm: 'size-8 rounded-lg [&>svg]:size-4',
  md: 'size-10 rounded-lg [&>svg]:size-5',
  lg: 'size-14 rounded-2xl [&>svg]:size-8',
} as const;

export function BrandTile({ brand, size = 'md', className }: { brand: Brand; size?: keyof typeof TILE; className?: string }) {
  return (
    <span aria-hidden className={cn('grid shrink-0 place-items-center border border-border bg-surface dark:bg-surface-2', TILE[size], className)}>
      <BrandGlyph brand={brand} tone="brand" />
    </span>
  );
}
