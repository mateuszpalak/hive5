import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), api: {}, useSession: vi.fn(), useWsEvent: vi.fn() }));
const { endText, sessionName, STATUS_WORD } = await import('./herdr-live');
const { PairingCancelled } = await import('./pairing');

// PLQ-478: the runners module follows the active language (tests run in Polish by default)
afterEach(() => setLocalePreference('pl'));

describe('runners in English', () => {
  it('names herdr sessions, their states and the end of a live view', () => {
    setLocalePreference('en');
    expect(sessionName({ title: null, agent: null })).toBe('herdr session');
    expect(STATUS_WORD.blocked).toBe('waiting for you');
    expect(endText('offline')).toBe('The device disconnected.');
    expect(endText('weird')).toBe('Preview ended (weird).');
    expect(new PairingCancelled().message).toBe('Pairing cancelled');
    setLocalePreference('pl');
    expect(STATUS_WORD.blocked).toBe('czeka na Ciebie');
  });
});
