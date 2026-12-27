import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CountBadge } from './Badge';
import { RollingNumber } from './RollingNumber';

describe('<RollingNumber> (D173)', () => {
  it('shows the label, or the value when there is none, in tabular figures', () => {
    const { rerender, container } = render(<RollingNumber value={3} />);
    expect(screen.getByText('3')).toBeTruthy();
    expect(container.firstElementChild!.className).toContain('tabular-nums');
    rerender(<RollingNumber value={4} label="4/9" />);
    expect(screen.getByText('4/9')).toBeTruthy();
  });

  it('keeps the CountBadge cap at 99+', () => {
    render(<CountBadge count={140} />);
    expect(screen.getByText('99+')).toBeTruthy();
  });
});
