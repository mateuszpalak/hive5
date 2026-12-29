import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { setLocalePreference } from '@/lib/i18n';

const devices = vi.hoisted(() => ({ answer: {} as { data?: unknown; isError?: boolean } }));
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useSession: () => ({ user: { id: 'me' } }) }));
vi.mock('./api', () => ({ useDevices: () => devices.answer }));

import { useDevicesValue } from './settings-values';

const device = (over: object) => ({ ownerId: 'me', online: false, revokedAt: null, ...over });
const value = () => renderHook(() => useDevicesValue()).result.current;

describe('the value of Settings → Devices (PLQ-948)', () => {
  afterEach(() => setLocalePreference('pl'));

  it('counts my devices and those online, not the revoked ones or those of others', () => {
    setLocalePreference('en');
    devices.answer = { data: [device({ online: true }), device({}), device({ revokedAt: '2026-12-01T00:00:00Z' }), device({ ownerId: 'ola', online: true })] };
    expect(value()).toBe('2 devices, 1 online');
    devices.answer = { data: [] };
    expect(value()).toBe('no devices');
  });

  it('is unknown while loading and after an error, also when an old answer is left', () => {
    devices.answer = {};
    expect(value()).toBeNull();
    devices.answer = { data: [device({})], isError: true };
    expect(value()).toBeNull();
  });
});
