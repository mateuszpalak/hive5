import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Avatar } from './Avatar';
import { celebrate } from './celebrate';
import { EmptyState } from './EmptyState';
import { DEFAULT_MASCOT, resolveAgentAvatar } from './mascots';

describe('resolveAgentAvatar', () => {
  it('keeps image URLs as they are', () => {
    expect(resolveAgentAvatar('https://x.test/a.png', 'code-reviewer')).toEqual({ image: 'https://x.test/a.png', emoji: null, mascot: null });
  });

  it('gives catalog agents the placeholder bee with their emoji as a prop', () => {
    expect(resolveAgentAvatar('🔍', 'code-reviewer')).toEqual({ image: DEFAULT_MASCOT, emoji: '🔍', mascot: 'code-reviewer' });
    // lists without a slug still match by the catalog emoji (variation selector or not)
    expect(resolveAgentAvatar('🛠', null).mascot).toBe('implementer');
    expect(resolveAgentAvatar(null, 'team-digest')).toEqual({ image: DEFAULT_MASCOT, emoji: '☀️', mascot: 'team-digest' });
  });

  it('leaves a custom emoji alone, and 🐝 is the plush bee itself', () => {
    expect(resolveAgentAvatar('🦊', 'code-reviewer')).toEqual({ image: null, emoji: '🦊', mascot: null });
    expect(resolveAgentAvatar('🐝')).toEqual({ image: DEFAULT_MASCOT, emoji: null, mascot: null });
    expect(resolveAgentAvatar(null, 'my-agent')).toEqual({ image: null, emoji: null, mascot: null });
  });
});

describe('Avatar (agent)', () => {
  it('renders the mascot with the role emoji badge', () => {
    const { container } = render(<Avatar kind="agent" name="Code Reviewer" src="🔍" size="lg" />);
    expect(screen.getByRole('img', { name: 'Code Reviewer' })).toBeTruthy();
    expect(container.querySelector('img')?.getAttribute('src')).toBe(DEFAULT_MASCOT);
    expect(screen.getByText('🔍')).toBeTruthy();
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
