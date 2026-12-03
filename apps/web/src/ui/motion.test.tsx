import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Dialog } from './Dialog';
import { Collapse } from './motion';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (Element.prototype as { getAnimations?: unknown }).getAnimations;
});

/** jsdom runs no animations: fake one running exit animation whose end the test controls. */
function fakeRunningAnimation() {
  let finish = () => {};
  const finished = new Promise<void>((resolve) => (finish = resolve));
  const animation = { finished, effect: { getComputedTiming: () => ({ endTime: 140 }) } };
  (Element.prototype as { getAnimations?: unknown }).getAnimations = () => [animation];
  return () => act(async () => finish());
}

describe('usePresence (Dialog)', () => {
  it('keeps a closed dialog mounted and inert until its exit animation ends, focus goes back at once', async () => {
    const end = fakeRunningAnimation();
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Open</button>
          <Dialog open={open} onClose={() => setOpen(false)} title="Hello" />
        </>
      );
    }
    render(<Host />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('data-state')).toBe('open');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    // leaving: still in the DOM, marked closed and inert, focus already back on the opener
    expect(dialog.isConnected).toBe(true);
    expect(dialog.getAttribute('data-state')).toBe('closed');
    expect(dialog.hasAttribute('inert')).toBe(true);
    expect(document.activeElement).toBe(opener);
    await end();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('without running animations a closed dialog leaves in the same commit', () => {
    const { rerender } = render(<Dialog open onClose={() => {}} title="Hi" />);
    rerender(<Dialog open={false} onClose={() => {}} title="Hi" />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Collapse', () => {
  it('keeps the content while it folds away, then unmounts it', async () => {
    const end = fakeRunningAnimation();
    const { rerender } = render(
      <Collapse open>
        <p>Body</p>
      </Collapse>,
    );
    const outer = screen.getByText('Body').parentElement!.parentElement!;
    expect(outer.getAttribute('data-state')).toBe('open');
    rerender(
      <Collapse open={false}>
        <p>Body</p>
      </Collapse>,
    );
    expect(screen.getByText('Body')).toBeTruthy();
    expect(outer.getAttribute('data-state')).toBe('closed');
    expect(outer.hasAttribute('inert')).toBe(true);
    await end();
    expect(screen.queryByText('Body')).toBeNull();
  });
});
