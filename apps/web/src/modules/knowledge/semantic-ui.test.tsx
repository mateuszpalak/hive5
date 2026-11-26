import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { FALLBACK_TEXT, MatchBadges, SearchModeNote, SearchModeSelect, indexProgress, parseMode } from './semantic';
import type { SearchMode } from './types';

describe('search modes', () => {
  it('parses the URL param', () => {
    expect(parseMode('hybrid')).toBe('hybrid');
    expect(parseMode('semantic')).toBe('semantic');
    expect(parseMode('fulltext')).toBe('fulltext');
    expect(parseMode('vector')).toBeUndefined();
    expect(parseMode(undefined)).toBeUndefined();
  });

  it('computes index progress', () => {
    expect(indexProgress({ indexed: 0, total: 0 })).toBe(100);
    expect(indexProgress({ indexed: 1, total: 3 })).toBe(33);
    expect(indexProgress({ indexed: 5, total: 4 })).toBe(100);
  });
});

function ModeHarness() {
  const [mode, setMode] = useState<SearchMode | undefined>(undefined);
  return (
    <>
      <SearchModeSelect value={mode} onChange={setMode} />
      <output data-testid="mode">{mode ?? 'default'}</output>
    </>
  );
}

describe('SearchModeSelect', () => {
  it('switches between the org default and explicit modes', () => {
    render(<ModeHarness />);
    const select = screen.getByLabelText('Tryb wyszukiwania') as HTMLSelectElement;
    expect(select.value).toBe('');
    fireEvent.change(select, { target: { value: 'semantic' } });
    expect(screen.getByTestId('mode').textContent).toBe('semantic');
    fireEvent.change(select, { target: { value: '' } });
    expect(screen.getByTestId('mode').textContent).toBe('default');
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
