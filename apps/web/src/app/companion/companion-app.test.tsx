import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CompanionLook, CompanionWindow } from '@/platform';
import { CompanionApp } from './CompanionApp';

function fakeWindow(look: CompanionLook) {
  let push: (l: CompanionLook) => void = () => {};
  const win = {
    look: vi.fn(async () => look),
    onLook: vi.fn(async (h: (l: CompanionLook) => void) => {
      push = h;
      return () => {};
    }),
    openGuide: vi.fn(async () => {}),
    startDragging: vi.fn(async () => {}),
    moveBy: vi.fn(async () => {}),
  } satisfies CompanionWindow;
  return { win, push: (l: CompanionLook) => act(() => push(l)) };
}

afterEach(cleanup);

describe('Guide companion window (PLQ-692)', () => {
  it('opens the chat with the Guide on a click and shows a dot only when the Guide has news', async () => {
    const { win, push } = fakeWindow({ name: 'Guide', avatar: '🧭', attention: false });
    render(<CompanionApp win={win} />);
    const body = await screen.findByRole('button', { name: 'Czat: Guide' });
    expect(screen.queryByTestId('companion-dot')).toBeNull();
    fireEvent.click(body);
    expect(win.openGuide).toHaveBeenCalledOnce();
    await push({ name: 'Guide', avatar: '🧭', attention: true });
    expect(screen.getByTestId('companion-dot')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Czat: Guide. Guide ma coś dla Ciebie' })).toBeTruthy();
  });

  it('draws the plush Guide bee with moving wings, never the stored emoji avatar (D113)', async () => {
    const { win } = fakeWindow({ name: 'Guide', avatar: '🧭', attention: false });
    render(<CompanionApp win={win} />);
    const bee = await screen.findByTestId('companion-bee');
    expect(bee.querySelector('img')?.getAttribute('src')).toBe('/mascots/hive5-guide.webp');
    expect(bee.querySelectorAll('.mascot-wing')).toHaveLength(2);
    expect(bee.dataset.mood).toBe('idle');
    expect(document.body.textContent).not.toContain('🧭');
  });

  it('a drag moves the window and does not open the Guide', async () => {
    const { win } = fakeWindow({ name: 'Guide', avatar: null, attention: false });
    render(<CompanionApp win={win} />);
    const body = await screen.findByRole('button', { name: 'Czat: Guide' });
    fireEvent.pointerDown(body, { button: 0, screenX: 10, screenY: 10 });
    fireEvent.pointerMove(body, { screenX: 11, screenY: 11 });
    expect(win.startDragging).not.toHaveBeenCalled();
    fireEvent.pointerMove(body, { screenX: 30, screenY: 10 });
    fireEvent.click(body);
    expect(win.startDragging).toHaveBeenCalledOnce();
    expect(win.openGuide).not.toHaveBeenCalled();
  });

  it('moves with the arrow keys and has no hide button (only Settings hides it)', async () => {
    const { win } = fakeWindow({ name: '', avatar: null, attention: false });
    render(<CompanionApp win={win} />);
    const body = await screen.findByRole('button', { name: 'Czat: Przewodnik' });
    const dpr = window.devicePixelRatio;
    fireEvent.keyDown(body, { key: 'ArrowLeft' });
    fireEvent.keyDown(body, { key: 'ArrowDown', shiftKey: true });
    expect(win.moveBy.mock.calls).toEqual([
      [-16 * dpr, 0],
      [0, 64 * dpr],
    ]);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });
});
