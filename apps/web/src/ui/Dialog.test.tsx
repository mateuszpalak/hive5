import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Dialog } from './Dialog';

afterEach(cleanup);

/** Like the "Invite to the team" dialog: a controlled field with `autoFocus` and an inline `onClose`. */
function FormDialog({ onClose = () => {} }: { onClose?: () => void }) {
  const [value, setValue] = useState('');
  return (
    <Dialog open onClose={() => onClose()} title="Invite to the team">
      <input aria-label="Email" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
    </Dialog>
  );
}

/** Types one character at a time the way a keyboard does: focus decides where it lands. */
function typeInto(el: HTMLInputElement, text: string) {
  for (const ch of text) {
    expect(document.activeElement).toBe(el);
    fireEvent.change(el, { target: { value: el.value + ch } });
  }
}

describe('Dialog focus (PLQ-497)', () => {
  it('keeps focus in the field while typing several characters', () => {
    render(<FormDialog />);
    const input = screen.getByRole('textbox', { name: 'Email' }) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    typeInto(input, 'alice@example.com');
    expect(input.value).toBe('alice@example.com');
    expect(document.activeElement).toBe(input);
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: /close|zamknij/i }));
  });

  it('focuses the first control when nothing inside asked for focus', () => {
    render(
      <Dialog open onClose={() => {}} title="Plain">
        <p>Text</p>
      </Dialog>,
    );
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /close|zamknij/i }));
  });

  it('gives focus back to the opener on close, not to the autofocused field', () => {
    function Host() {
      const [open, setOpen] = useState(false);
      const [value, setValue] = useState('');
      return (
        <>
          <button onClick={() => setOpen(true)}>Invite</button>
          <Dialog open={open} onClose={() => setOpen(false)} title="Invite to the team">
            <input aria-label="Email" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
          </Dialog>
        </>
      );
    }
    render(<Host />);
    const opener = screen.getByRole('button', { name: 'Invite' });
    opener.focus();
    fireEvent.click(opener);
    const input = screen.getByRole('textbox', { name: 'Email' }) as HTMLInputElement;
    typeInto(input, 'bob');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('Escape calls the latest onClose after re-renders', () => {
    const onClose = vi.fn();
    render(<FormDialog onClose={onClose} />);
    const input = screen.getByRole('textbox', { name: 'Email' }) as HTMLInputElement;
    typeInto(input, 'ab');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
