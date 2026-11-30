import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')) }));
const { authLabel, emptyForm, STATUS_TEXT, TASK_STATE_TEXT, validateForm } = await import('./logic');

// PLQ-478: the A2A module follows the active language (tests run in Polish by default)
afterEach(() => setLocalePreference('pl'));

describe('a2a in English', () => {
  it('labels statuses, auth and form errors', () => {
    setLocalePreference('en');
    expect(STATUS_TEXT.auth_failed).toBe('Authentication failed');
    expect(TASK_STATE_TEXT['input-required']).toBe('Waiting for a reply');
    expect(authLabel({ kind: 'api_key', headerName: 'X-Key', configured: true })).toBe('key in the X-Key header');
    expect(validateForm({ ...emptyForm, cardUrl: 'ftp://x' }).cardUrl).toBe('The address must start with http:// or https://');
    setLocalePreference('pl');
    expect(STATUS_TEXT.auth_failed).toBe('Błąd uwierzytelnienia');
  });
});
