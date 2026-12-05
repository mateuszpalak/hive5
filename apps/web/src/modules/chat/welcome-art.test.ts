import { describe, expect, it } from 'vitest';
import { ILLUSTRATIONS, defaultMascotFor } from '@/ui';
import { welcomeArt } from './welcome-art';

describe('welcomeArt (the plush welcome of a new conversation)', () => {
  it('shows the default bee an agent without any avatar always gets (D71)', () => {
    expect(welcomeArt({ avatar: null, slug: 'pisarka', name: 'Pisarka' })).toBe(defaultMascotFor('pisarka'));
  });
  it('keeps catalog mascots, and the generic bee for an emoji, an uploaded image or no agent', () => {
    expect(welcomeArt({ avatar: '🔍', slug: 'code-reviewer', name: 'Code Reviewer' })).toBe('/mascots/code-reviewer.webp');
    expect(welcomeArt({ avatar: '🦊', slug: 'fox', name: 'Fox' })).toBe(ILLUSTRATIONS.bee);
    expect(welcomeArt({ avatar: 'https://x.test/a.png', slug: 'x', name: 'X' })).toBe(ILLUSTRATIONS.bee);
    expect(welcomeArt(null)).toBe(ILLUSTRATIONS.bee);
  });
});
