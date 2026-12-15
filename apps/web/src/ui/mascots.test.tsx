import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Avatar, BEE_HUES, beeAvatar, beeHue, chosenBeeHue } from './Avatar';
import { celebrate } from './celebrate';
import { EmptyState } from './EmptyState';
import { DEFAULT_MASCOT, DEFAULT_MASCOT_VARIANTS, defaultMascotFor, resolveAgentAvatar } from './mascots';

describe('resolveAgentAvatar', () => {
  it('keeps image URLs as they are', () => {
    expect(resolveAgentAvatar('https://x.test/a.png', 'code-reviewer')).toEqual({ image: 'https://x.test/a.png', emoji: null, mascot: null });
  });

  it('gives catalog agents their own plush mascot', () => {
    expect(resolveAgentAvatar('🔍', 'code-reviewer')).toEqual({ image: '/mascots/code-reviewer.webp', emoji: null, mascot: 'code-reviewer' });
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
    const seen = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'pisarka', 'skryba'].map((s) => defaultMascotFor(s)));
    expect(seen.size).toBeGreaterThan(3);
    for (let i = 1; i <= DEFAULT_MASCOT_VARIANTS; i++) expect(existsSync(join(dir, `default-${i}.webp`))).toBe(true);
    expect(resolveAgentAvatar('🦊', null, 'x').image).toBeNull();
    expect(resolveAgentAvatar('https://x.test/a.png', null, 'x').image).toBe('https://x.test/a.png');
    expect(resolveAgentAvatar(null, 'team-digest', 'team-digest').image).toBe('/mascots/team-digest.webp');
  });
});

describe('Avatar (agent)', () => {
  it('draws a catalog agent as the geometric bee on a rounded tile up to 32 px, without an emoji badge', () => {
    const { container } = render(<Avatar kind="agent" name="Code Reviewer" src="🔍" size="md" />);
    expect(screen.getByRole('img', { name: 'Code Reviewer' })).toBeTruthy();
    expect(container.querySelector('[data-agent-tile]')?.className).toContain('rounded-[8px]');
    expect(container.querySelector('[data-agent-bee]')).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByText('🔍')).toBeNull();
  });

  it('gives each agent a stable honey-family hue', () => {
    expect(BEE_HUES).toContain(beeHue('code-reviewer'));
    expect(beeHue('code-reviewer')).toBe(beeHue('code-reviewer'));
    const seen = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map(beeHue));
    expect(seen.size).toBeGreaterThan(2);
  });

  it('draws the plush bee with felt wings at 40 px and up (D120), resting until it works', () => {
    const { container } = render(<Avatar kind="agent" name="Code Reviewer" src="🔍" size="lg" />);
    expect(container.querySelector('[data-agent-bee]')).toBeNull();
    expect(container.querySelector('[data-plush-bee] img')?.getAttribute('src')).toBe('/mascots/code-reviewer.webp');
    expect(container.querySelector('[data-plush-bee]')?.className).toContain('mascot-rest');
    expect(container.querySelectorAll('.mascot-wing')).toHaveLength(2);
    expect(screen.queryByText('🔍')).toBeNull();
    const guide = render(<Avatar kind="agent" name="Hive5 Guide" slug="hive5-guide" size="xl" />);
    expect(guide.container.querySelector('img')?.getAttribute('src')).toBe('/mascots/hive5-guide.webp');
    const fox = render(<Avatar kind="agent" name="Lis" src="🦊" size="lg" />);
    expect(fox.container.querySelector('img')?.getAttribute('src')).toBe(defaultMascotFor('Lis'));
    expect(fox.container.textContent).not.toContain('🦊');
  });

  it('keeps the plush bee for brand moments', () => {
    const { container } = render(<Avatar kind="agent" name="Pszczoła" src="🐝" plush />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(DEFAULT_MASCOT);
    const reviewer = render(<Avatar kind="agent" name="Code Reviewer" src="🔍" size="lg" plush />);
    expect(reviewer.container.querySelector('img')?.getAttribute('src')).toBe('/mascots/code-reviewer.webp');
  });

  it('ignores a stored emoji (D113), keeps an uploaded image and draws the chosen hue', () => {
    const { container } = render(<Avatar kind="agent" name="Lis" src="🦊" />);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByText('🦊')).toBeNull();
    expect(container.querySelector('[data-agent-bee]')).toBeTruthy();
    const hued = render(<Avatar kind="agent" name="Lis" src={beeAvatar(2)} />);
    expect(hued.container.querySelector('[data-agent-bee] circle')?.getAttribute('fill')).toBe(BEE_HUES[2]);
    expect(chosenBeeHue('bee:9')).toBeNull();
    expect(resolveAgentAvatar('bee:1', null, null)).toEqual({ image: null, emoji: null, mascot: null });
    const uploaded = render(<Avatar kind="agent" name="Custom" src="https://x.test/a.png" />);
    expect(uploaded.container.querySelector('img')?.getAttribute('src')).toBe('https://x.test/a.png');
  });

  it('draws people as round initials', () => {
    render(<Avatar name="Ann Lee" />);
    expect(screen.getByRole('img', { name: 'Ann Lee' }).className).toContain('rounded-full');
    expect(screen.getByText('AL')).toBeTruthy();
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
    expect(celebrate()).toBe(false);
  });

  it('stays still under prefers-reduced-motion', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), media: q }));
    expect(celebrate({ force: true })).toBe(false);
    expect(document.querySelector('[data-celebrate]')).toBeNull();
  });
});
