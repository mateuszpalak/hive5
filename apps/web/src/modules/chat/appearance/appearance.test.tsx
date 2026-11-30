import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { CHAT_APPEARANCE_DEFAULTS, type ChatAppearance } from '@hive/contracts';

const session = { settings: {} as Record<string, unknown>, updateSettings: vi.fn(async (_patch: Record<string, unknown>) => {}) };
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useSession: () => session }));
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: { error: vi.fn(), success: vi.fn() } }));

import { chatFrameProps, useChatAppearance } from './appearance';
import { AppearanceControls } from './AppearanceControls';

afterEach(() => {
  cleanup();
  session.settings = {};
  session.updateSettings.mockClear();
});

describe('useChatAppearance', () => {
  it('reads the stored look and saves every field on a change (the server replaces the object)', () => {
    session.settings = { chatAppearance: { layout: 'bubbles', wallpaper: 'nope' } };
    const { result } = renderHook(() => useChatAppearance());
    expect(result.current[0]).toEqual({ ...CHAT_APPEARANCE_DEFAULTS, layout: 'bubbles' });
    act(() => result.current[1]({ textSize: 'l' }));
    expect(session.updateSettings).toHaveBeenCalledWith({ chatAppearance: { layout: 'bubbles', textSize: 'l', density: 'comfortable', wallpaper: 'none' } });
  });
});

describe('chatFrameProps', () => {
  it('puts the look on the message box as data attributes', () => {
    const a: ChatAppearance = { layout: 'bubbles', textSize: 's', density: 'compact', wallpaper: 'meadow' };
    expect(chatFrameProps(a)).toEqual({ className: 'chat-frame', 'data-chat-layout': 'bubbles', 'data-chat-text': 's', 'data-chat-density': 'compact', 'data-chat-wallpaper': 'meadow' });
  });
});

describe('AppearanceControls', () => {
  it('shows four labelled groups of radios and reports the picked value', () => {
    const onChange = vi.fn();
    render(<AppearanceControls value={CHAT_APPEARANCE_DEFAULTS} onChange={onChange} />);
    for (const name of ['Układ', 'Rozmiar tekstu', 'Gęstość', 'Tapeta']) expect(screen.getByRole('radiogroup', { name })).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'Płasko' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('radio', { name: 'Średni tekst' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Dymki' }));
    expect(onChange).toHaveBeenLastCalledWith({ layout: 'bubbles' });
    fireEvent.click(screen.getByRole('radio', { name: 'Duży tekst' }));
    expect(onChange).toHaveBeenLastCalledWith({ textSize: 'l' });
    fireEvent.click(screen.getByRole('radio', { name: 'Kompaktowo' }));
    expect(onChange).toHaveBeenLastCalledWith({ density: 'compact' });
    fireEvent.click(screen.getByRole('radio', { name: 'Plaster miodu' }));
    expect(onChange).toHaveBeenLastCalledWith({ wallpaper: 'honeycomb' });
  });
});
