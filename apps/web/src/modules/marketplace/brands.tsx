import { siAnthropic, siClaude, siGithub, siGitlab, siGoogle, siJira, siLinear, siNotion, siSentry, siVercel, type SimpleIcon } from 'simple-icons';

/** Real logos of the services we integrate with (simple-icons, CC0). Keyed by item slug or manifest icon name. */
const BRANDS: Record<string, SimpleIcon> = {
  github: siGithub,
  gitlab: siGitlab,
  linear: siLinear,
  sentry: siSentry,
  claude: siClaude,
  anthropic: siAnthropic,
  google: siGoogle,
  jira: siJira,
  notion: siNotion,
  vercel: siVercel,
};

/** Brands without a simple-icons entry: a monogram tile in the brand colours. */
const MONOGRAMS: Record<string, { text: string; hex: string }> = {
  codex: { text: 'Cx', hex: '000000' },
  openai: { text: 'AI', hex: '000000' },
};

export type Brand = { kind: 'svg'; title: string; path: string; hex: string } | { kind: 'mono'; title: string; text: string; hex: string };

export function findBrand(...keys: (string | null | undefined)[]): Brand | null {
  for (const raw of keys) {
    const key = raw?.toLowerCase();
    if (!key) continue;
    const si = BRANDS[key];
    if (si) return { kind: 'svg', title: si.title, path: si.path, hex: si.hex };
    const mono = MONOGRAMS[key];
    if (mono) return { kind: 'mono', title: key, ...mono };
  }
  return null;
}

export function BrandGlyph({ brand }: { brand: Brand }) {
  if (brand.kind === 'mono') return <span className="font-semibold tracking-tight text-white [font-size:0.8em]">{brand.text}</span>;
  return (
    <svg viewBox="0 0 24 24" role="img" aria-label={brand.title} fill="#fff">
      <path d={brand.path} />
    </svg>
  );
}
