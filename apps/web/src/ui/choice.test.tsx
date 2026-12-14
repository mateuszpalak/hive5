import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Choice } from './Choice';

describe('Choice', () => {
  it('is a radio by default and reports a pick', () => {
    const onChange = vi.fn();
    render(
      <Choice checked={false} onChange={onChange}>
        Server
      </Choice>,
    );
    const radio = screen.getByRole('radio', { name: 'Server' });
    expect(radio.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(radio);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('toggles as a checkbox and ignores an unavailable option', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <Choice multiple checked onChange={onChange}>
        Ann
      </Choice>,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ann' }));
    expect(onChange).toHaveBeenCalledWith(false);
    onChange.mockClear();
    rerender(
      <Choice multiple checked={false} unavailable onChange={onChange} layout="row">
        Ann
      </Choice>,
    );
    const box = screen.getByRole('checkbox', { name: 'Ann' });
    expect(box.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(box);
    expect(onChange).not.toHaveBeenCalled();
  });
});
