import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { ComposerField, type ComposerFieldProps } from './ComposerField';

afterEach(cleanup);

function Field(props: Partial<ComposerFieldProps> & { onSubmit: () => void }) {
  const [value, setValue] = useState('');
  return <ComposerField value={value} onChange={setValue} sendLabel="Send" aria-label="field" {...props} />;
}

describe('ComposerField (PLQ-627: the one composer frame)', () => {
  it('row: Enter sends, Shift+Enter does not; no bar', () => {
    const onSubmit = vi.fn();
    render(<Field onSubmit={onSubmit} />);
    expect(screen.queryByTestId('composer-bar')).toBeNull();
    const box = screen.getByRole('textbox', { name: 'field' });
    fireEvent.change(box, { target: { value: 'hi' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('bar (the agent page): the field over the tools and the send control; Ctrl/⌘+Enter starts, Enter adds a line', () => {
    const onSubmit = vi.fn();
    render(<Field onSubmit={onSubmit} layout="bar" submitKey="mod-enter" tools={<span>Plan · MacBook</span>} sendTestId="run" />);
    const bar = screen.getByTestId('composer-bar');
    const box = screen.getByRole('textbox', { name: 'field' });
    expect(bar.contains(box)).toBe(false);
    expect(within(bar).getByTestId('composer-tools').textContent).toBe('Plan · MacBook');
    expect((within(bar).getByTestId('run') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'fix it' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    fireEvent.click(within(bar).getByTestId('run'));
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it('a custom send control replaces the round button', () => {
    render(<Field onSubmit={vi.fn()} layout="bar" send={<button type="button">Hold to run</button>} />);
    expect(within(screen.getByTestId('composer-bar')).getByRole('button', { name: 'Hold to run' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  });
});
