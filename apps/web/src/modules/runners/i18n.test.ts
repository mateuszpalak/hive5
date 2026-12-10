import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), api: {}, useSession: vi.fn(), useWsEvent: vi.fn() }));
const { PairingCancelled } = await import('./pairing');

afterEach(() => setLocalePreference('pl'));

describe('runners in English', () => {
  it('names a cancelled pairing', () => {
    setLocalePreference('en');
    expect(new PairingCancelled().message).toBe('Pairing cancelled');
  });
});
