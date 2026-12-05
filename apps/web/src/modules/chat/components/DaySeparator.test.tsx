import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { DaySeparator } from './DaySeparator';

afterEach(cleanup);

describe('DaySeparator (D70)', () => {
  it('sticks as an opaque pill with a stroke, so messages under it never show through the date', () => {
    const { container } = render(<DaySeparator label="saturday, November 28" />);
    const row = container.querySelector('[data-chat-day]');
    expect(row?.className).toContain('sticky');
    const pill = screen.getByText('saturday, November 28');
    expect(pill.className).toMatch(/\bbg-surface\b/);
    expect(pill.className).toMatch(/\bborder-border\b/);
    expect(pill.className).toMatch(/\btext-xs\b/);
    expect(pill.className).toMatch(/\btext-muted\b/);
    // never the plane's own tone again: that is what let the bubbles under it collide with the date
    expect(pill.className).not.toMatch(/\bbg-bg\b/);
  });

  it('lets clicks through the full-width sticky row to the messages under it', () => {
    const { container } = render(<DaySeparator label="today" />);
    expect(container.querySelector('[data-chat-day]')?.className).toContain('pointer-events-none');
  });
});
