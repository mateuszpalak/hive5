import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Avatar } from './Avatar';
import { celebrate } from './celebrate';
import { EmptyState } from './EmptyState';
import { DEFAULT_MASCOT, DEFAULT_MASCOT_VARIANTS, defaultMascotFor, resolveAgentAvatar } from './mascots';

describe('resolveAgentAvatar', () => {
  it('keeps image URLs as they are', () => {
    expect(resolveAgentAvatar('https://x.test/a.png', 'code-reviewer')).toEqual({ image: 'https://x.test/a.png', emoji: null, mascot: null });
  });

  it('gives catalog agents their own plush mascot', () => {
    expect(resolveAgentAvatar('🔍', 'code-reviewer')).toEqual({ image: '/mascots/code-reviewer.webp', emoji: null, mascot: 'code-reviewer' });
    // lists without a slug still match by the catalog emoji (variation selector or not)
    expect(resolveAgentAvatar('🛠', null)).toEqual({ image: '/mascots/implementer.webp', emoji: null, mascot: 'implementer' });
    expect(resolveAgentAvatar(null, 'team-digest')).toEqual({ image: '/mascots/team-digest.webp', emoji: null, mascot: 'team-digest' });
  });

  it('every catalog agent has art on disk', async () => {
    const { existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { CATALOG_MASCOTS, MASCOT_ART } = await import('./mascots');
    const dir = join(import.meta.dirname, '../../public/mascots');
    for (const slug of Object.keys(CATALOG_MASCOTS)) {
      expect(MASCOT_ART.has(slug)).toBe(true);
      expect(existsSync(join(dir, `${slug}.webp`)), slug).toBe(true);
    }
  });

  it('leaves a custom emoji alone, and 🐝 is the plush bee itself', () => {
    expect(resolveAgentAvatar('🦊', 'code-reviewer')).toEqual({ image: null, emoji: '🦊', mascot: null });
    expect(resolveAgentAvatar('🐝')).toEqual({ image: DEFAULT_MASCOT, emoji: null, mascot: null });
    expect(resolveAgentAvatar(null, 'my-agent')).toEqual({ image: null, emoji: null, mascot: null });
  });

  it('gives an agent without any avatar one of the default plush bees, always the same one (D71)', async () => {
    const { existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    const dir = join(import.meta.dirname, '../../public/mascots');
    const first = resolveAgentAvatar(null, 'my-agent', 'my-agent');
    expect(first.image).toMatch(/^\/mascots\/default-[1-6]\.webp$/);
    expect(resolveAgentAvatar('  ', 'my-agent', 'my-agent')).toEqual(first);
    // spread over the variants, each file on disk
    const seen = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'pisarka', 'skryba'].map((s) => defaultMascotFor(s)));
    expect(seen.size).toBeGreaterThan(3);
    for (let i = 1; i <= DEFAULT_MASCOT_VARIANTS; i++) expect(existsSync(join(dir, `default-${i}.webp`))).toBe(true);
    // a chosen emoji, an uploaded image and catalog art win over the default
    expect(resolveAgentAvatar('🦊', null, 'x').image).toBeNull();
    expect(resolveAgentAvatar('https://x.test/a.png', null, 'x').image).toBe('https://x.test/a.png');
    expect(resolveAgentAvatar(null, 'team-digest', 'team-digest').image).toBe('/mascots/team-digest.webp');
  });
});

describe('Avatar (agent)', () => {
  it('renders the dedicated mascot without an emoji badge', () => {
    const { container } = render(<Avatar kind="agent" name="Code Reviewer" src="🔍" size="lg" />);
    expect(screen.getByRole('img', { name: 'Code Reviewer' })).toBeTruthy();
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/mascots/code-reviewer.webp');
    expect(screen.queryByText('🔍')).toBeNull();
  });

  it('🐝 shows the shared plush bee', () => {
    const { container } = render(<Avatar kind="agent" name="Pszczoła" src="🐝" />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(DEFAULT_MASCOT);
  });

  it('renders a custom emoji on the plush tile', () => {
    const { container } = render(<Avatar kind="agent" name="Lis" src="🦊" />);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('🦊')).toBeTruthy();
  });
});

describe('EmptyState', () => {
  it('shows an illustration instead of the icon', () => {
    const { container } = render(<EmptyState icon={<svg data-testid="icon" />} illustration="/splash/hive.webp" title="Pusto" />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/splash/hive.webp');
    expect(screen.queryByTestId('icon')).toBeNull();
  });
});

describe('celebrate', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.querySelectorAll('[data-celebrate]').forEach((n) => n.remove());
  });

  it('flies a non-blocking bee, then rests for a while', () => {
    expect(celebrate({ force: true })).toBe(true);
    const layer = document.querySelector<HTMLElement>('[data-celebrate]');
    expect(layer?.style.pointerEvents).toBe('none');
    expect(layer?.getAttribute('aria-hidden')).toBe('true');
    expect(celebrate()).toBe(false); // cooldown keeps it rare
  });

  it('stays still under prefers-reduced-motion', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), media: q }));
    expect(celebrate({ force: true })).toBe(false);
    expect(document.querySelector('[data-celebrate]')).toBeNull();
  });
});
