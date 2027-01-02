import type { ReactElement } from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_HUES, Avatar, BEE_HUES, agentHue, beeAvatar, beeHue, chosenBeeHue } from './Avatar';
import { celebrate } from './celebrate';
import { EmptyState } from './EmptyState';
import { DEFAULT_MASCOT, resolveAgentAvatar } from './mascots';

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

  it('gives every agent without its own avatar the plain plush bee, with no props (D121)', () => {
    expect(resolveAgentAvatar(null, 'my-agent', 'my-agent').image).toBe(DEFAULT_MASCOT);
    expect(resolveAgentAvatar('  ', 'other-agent', 'other-agent').image).toBe(DEFAULT_MASCOT);
    expect(resolveAgentAvatar('🦊', null, 'x').image).toBeNull();
    expect(resolveAgentAvatar('https://x.test/a.png', null, 'x').image).toBe('https://x.test/a.png');
    expect(resolveAgentAvatar(null, 'team-digest', 'team-digest').image).toBe('/mascots/team-digest.webp');
  });
});

describe('the colour of an agent', () => {
  const tile = (ui: ReactElement) => render(ui).container.querySelector<HTMLElement>('[data-agent-tile]')!;
  const hueOf = (ui: ReactElement) => tile(ui).style.getPropertyValue('--agent-hue');

  it('is the same wherever the agent shows, with a slug or only a name', () => {
    expect(AGENT_HUES).toContain(agentHue('code-reviewer'));
    expect(agentHue(null, 'Code Reviewer')).toBe(agentHue('code-reviewer', 'Renamed'));
    expect(agentHue(null, 'Strażnik wydań')).toBe(agentHue('straznik-wydan'));
    expect(hueOf(<Avatar kind="agent" name="Ala" slug="ala" size="sm" />)).toBe(hueOf(<Avatar kind="agent" name="" slug="ala" size="xl" />));
  });

  it('spreads the agents over all colours', () => {
    const catalog = ['hive5-guide', 'code-reviewer', 'implementer', 'qa-tester', 'bug-triager', 'tech-planner', 'product-discovery', 'team-digest'];
    expect(new Set(catalog.map((slug) => agentHue(slug))).size).toBe(AGENT_HUES.length);
    const counts = new Map<number | null, number>();
    for (let i = 0; i < 600; i++) counts.set(agentHue(`agent-${i}`), (counts.get(agentHue(`agent-${i}`)) ?? 0) + 1);
    expect(counts.size).toBe(AGENT_HUES.length);
    for (const count of counts.values()) expect(count).toBeGreaterThan(70);
  });

  it('stays clear of honey and amber', () => {
    for (const hue of AGENT_HUES) expect(hue > 120 && hue <= 350).toBe(true);
  });

  it('leaves uploads, Hive5 itself and an unnamed agent on the plain tile', () => {
    expect(hueOf(<Avatar kind="agent" name="Ala" src="https://x.test/a.png" />)).toBe('');
    expect(hueOf(<Avatar kind="agent" name="Hive5" brand />)).toBe('');
    expect(hueOf(<Avatar kind="agent" name="" />)).toBe('');
  });

  it('keeps the wings still where asked', () => {
    expect(tile(<Avatar kind="agent" name="Ala" size="sm" still />).querySelector('.mascot-still')).toBeTruthy();
    expect(tile(<Avatar kind="agent" name="Ala" size="sm" />).querySelector('.mascot-still')).toBeNull();
  });
});

describe('Avatar (agent)', () => {
  it('draws a catalog agent as its plush bee at every size, without an emoji badge (D122)', () => {
    const { container } = render(<Avatar kind="agent" name="Code Reviewer" src="🔍" size="xs" />);
    expect(screen.getByRole('img', { name: 'Code Reviewer' })).toBeTruthy();
    expect(container.querySelector('[data-agent-bee]')).toBeNull();
    expect(container.querySelector('[data-plush-bee] img')?.getAttribute('src')).toBe('/mascots/code-reviewer.webp');
    expect(screen.queryByText('🔍')).toBeNull();
  });

  it('gives each agent a stable honey-family hue', () => {
    expect(BEE_HUES).toContain(beeHue('code-reviewer'));
    expect(beeHue('code-reviewer')).toBe(beeHue('code-reviewer'));
    const seen = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map(beeHue));
    expect(seen.size).toBeGreaterThan(2);
  });

  it('draws the plush bee with felt wings, resting until it works', () => {
    const { container } = render(<Avatar kind="agent" name="Code Reviewer" src="🔍" size="lg" />);
    expect(container.querySelector('[data-plush-bee] img')?.getAttribute('src')).toBe('/mascots/code-reviewer.webp');
    expect(container.querySelector('[data-plush-bee]')?.className).toContain('mascot-rest');
    expect(container.querySelectorAll('.mascot-wing')).toHaveLength(2);
    expect(screen.queryByText('🔍')).toBeNull();
    const guide = render(<Avatar kind="agent" name="Hive5 Guide" slug="hive5-guide" size="xl" />);
    expect(guide.container.querySelector('img')?.getAttribute('src')).toBe('/mascots/hive5-guide.webp');
    const guideCompass = render(<Avatar kind="agent" name="Hive5 Guide" src="🧭" slug="hive5-guide" size="xl" />);
    expect(guideCompass.container.querySelector('img')?.getAttribute('src')).toBe('/mascots/hive5-guide.webp');
    const fox = render(<Avatar kind="agent" name="Lis" src="🦊" size="lg" />);
    expect(fox.container.querySelector('img')?.getAttribute('src')).toBe(DEFAULT_MASCOT);
    expect(fox.container.textContent).not.toContain('🦊');
  });

  it('keeps the plush bee for brand moments', () => {
    const { container } = render(<Avatar kind="agent" name="Pszczoła" src="🐝" />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(DEFAULT_MASCOT);
    const reviewer = render(<Avatar kind="agent" name="Code Reviewer" src="🔍" size="lg" />);
    expect(reviewer.container.querySelector('img')?.getAttribute('src')).toBe('/mascots/code-reviewer.webp');
  });

  it('ignores a stored emoji or bee hue (D113, D122) and keeps an uploaded image', () => {
    const { container } = render(<Avatar kind="agent" name="Lis" src="🦊" />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(DEFAULT_MASCOT);
    expect(screen.queryByText('🦊')).toBeNull();
    const hued = render(<Avatar kind="agent" name="Lis" src={beeAvatar(2)} />);
    expect(hued.container.querySelector('img')?.getAttribute('src')).toBe(DEFAULT_MASCOT);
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
