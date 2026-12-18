import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DetailsToggle } from './DetailsToggle';

afterEach(cleanup);

describe('DetailsToggle', () => {
  it('starts collapsed, names the panel only when open and reports clicks', () => {
    const onToggle = vi.fn();
    const { rerender } = render(<DetailsToggle open={false} onToggle={onToggle} controls="panel" />);
    const closed = screen.getByRole('button', { name: /Pokaż szczegóły|Show details/ });
    expect(closed.getAttribute('aria-expanded')).toBe('false');
    expect(closed.getAttribute('aria-controls')).toBeNull();
    fireEvent.click(closed);
    expect(onToggle).toHaveBeenCalledTimes(1);
    rerender(<DetailsToggle open onToggle={onToggle} controls="panel" />);
    const open = screen.getByRole('button', { name: /Ukryj szczegóły|Hide details/ });
    expect(open.getAttribute('aria-expanded')).toBe('true');
    expect(open.getAttribute('aria-controls')).toBe('panel');
  });
});
