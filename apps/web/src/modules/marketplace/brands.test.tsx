import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { BrandGlyph, BrandTile, CATALOG_BRANDS, findBrand, findItemBrand } from './brands';
import { ItemIcon } from './components';
import { LOGOS } from './logos/data';
import type { CatalogKind } from './types';

const repo = join(__dirname, '../../../../..');

function manifests(): { kind: CatalogKind; slug: string }[] {
  const out = new Map<string, { kind: CatalogKind; slug: string }>();
  const scan = (dir: string) => {
    for (const slug of readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)) {
      for (const version of readdirSync(join(dir, slug))) {
        const file = join(dir, slug, version, 'manifest.json');
        if (!existsSync(file)) continue;
        const m = JSON.parse(readFileSync(file, 'utf8')) as { kind: CatalogKind; slug: string };
        out.set(`${m.kind}/${m.slug}`, { kind: m.kind, slug: m.slug });
      }
    }
  };
  for (const kind of readdirSync(join(repo, 'catalog'), { withFileTypes: true }).filter((d) => d.isDirectory())) scan(join(repo, 'catalog', kind.name));
  scan(join(repo, 'plugins'));
  return [...out.values()];
}

const BRANDED_KINDS: CatalogKind[] = ['app', 'provider', 'guideline'];

describe('brand logos', () => {
  const items = manifests();

  it('finds the catalog on disk', () => {
    expect(items.some((i) => i.kind === 'guideline' && i.slug === 'python')).toBe(true);
  });

  it('gives every branded catalog item a real logo', () => {
    const missing = items.filter((i) => BRANDED_KINDS.includes(i.kind) && !findItemBrand(i.kind, i.slug)).map((i) => `${i.kind}/${i.slug}`);
    expect(missing).toEqual([]);
  });

  it('maps only items that exist, to logos that exist', () => {
    const known = new Set(items.map((i) => `${i.kind}/${i.slug}`));
    for (const [item, logo] of Object.entries(CATALOG_BRANDS)) {
      expect(known, item).toContain(item);
      expect(LOGOS, item).toHaveProperty(logo);
    }
  });

  it('resolves the requested marks', () => {
    expect(findItemBrand('provider', 'codex')?.title).toBe('OpenAI');
    expect(findItemBrand('provider', 'claude')?.title).toBe('Claude');
    expect(findItemBrand('guideline', 'go')?.title).toBe('Go');
    expect(findItemBrand('guideline', 'git-pr')?.title).toBe('Git');
    expect(findItemBrand('skill', 'security-review')).toBeNull();
    expect(findItemBrand('workflow', 'bugfix-sentry')).toBeNull();
  });

  it('keeps the original findBrand API', () => {
    expect(findBrand(null, 'GitHub')).toMatchObject({ kind: 'svg', title: 'GitHub', hex: '181717' });
    expect(findBrand('codex')?.title).toBe('OpenAI');
    expect(findBrand('sparkles', 'nope')).toBeNull();
  });

  it('flips monochrome marks for dark mode and keeps multicolour fills', () => {
    for (const [key, logo] of Object.entries(LOGOS)) {
      const r = parseInt(logo.hex.slice(1, 3), 16),
        g = parseInt(logo.hex.slice(3, 5), 16),
        b = parseInt(logo.hex.slice(5, 7), 16);
      if ((r * 299 + g * 587 + b * 114) / 1000 < 64) expect(logo, key).toHaveProperty('dark');
    }
    const { container } = render(<BrandTile brand={findBrand('python')!} />);
    expect([...container.querySelectorAll('path')].map((p) => p.getAttribute('fill'))).toEqual(['#3776AB', '#FFD43B']);
    const glyph = render(<BrandGlyph brand={findBrand('github')!} />).container.querySelector('svg')!;
    expect(glyph.getAttribute('fill')).toBe('#fff');
  });

  it('renders the logo instead of the emoji in item icons', () => {
    const { container } = render(<ItemIcon kind="guideline" icon="🐍" slug="python" />);
    expect(container.textContent).not.toContain('🐍');
    expect(container.querySelector('svg[aria-label="Python"]')).not.toBeNull();
  });

  it('draws the kind stroke icon instead of a catalog emoji (D113)', () => {
    const skill = render(<ItemIcon kind="skill" icon="🛡️" slug="security-review" />).container;
    expect(skill.textContent).not.toContain('🛡️');
    expect(skill.querySelector('svg')).not.toBeNull();
    expect(render(<ItemIcon kind="agent" icon="🤖" slug="code-reviewer" />).container.textContent).not.toContain('🤖');
  });
});
