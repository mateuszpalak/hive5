import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { FALLBACK_TEXT, MatchBadges, SearchModeNote, indexProgress } from './semantic';

describe('search modes', () => {
  it('computes index progress', () => {
    expect(indexProgress({ indexed: 0, total: 0 })).toBe(100);
    expect(indexProgress({ indexed: 1, total: 3 })).toBe(33);
    expect(indexProgress({ indexed: 5, total: 4 })).toBe(100);
  });
});

describe('MatchBadges', () => {
  it('shows which retrievers found the hit', () => {
    const { container, rerender } = render(<MatchBadges matchedBy={['fulltext', 'semantic']} score={0.5} />);
    expect(container.textContent).toContain('słowa');
    expect(container.textContent).toContain('znaczenie');
    expect(container.querySelector('[title]')?.getAttribute('title')).toBe('Trafność: 50%');
    rerender(<MatchBadges matchedBy={['semantic']} />);
    expect(container.textContent).not.toContain('słowa');
    rerender(<MatchBadges matchedBy={undefined} />);
    expect(container.textContent).toBe('');
  });
});

describe('SearchModeNote', () => {
  it('explains a full-text fallback', () => {
    const { container, rerender } = render(<SearchModeNote mode="fulltext" fallback="not-ready" />);
    expect(container.textContent).toBe(FALLBACK_TEXT['not-ready']);
    rerender(<SearchModeNote mode="hybrid" fallback={null} />);
    expect(container.textContent).toBe('Tryb: hybrydowe');
  });
});
