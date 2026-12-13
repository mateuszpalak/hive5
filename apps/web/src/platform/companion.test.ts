import { describe, expect, it, vi } from 'vitest';
import { PlatformCompanion } from './companion';

const ok = <T>(data: T) => Promise.resolve({ status: 'ok' as const, data });

describe('PlatformCompanion (PLQ-692)', () => {
  it('sends the Guide look only when it changes', async () => {
    const companionSetLook = vi.fn(() => ok(null));
    const c = new PlatformCompanion(true, { commands: async () => ({ companionSetLook }) as never });
    const look = { name: 'Guide', avatar: '🧭', attention: false };
    await c.setLook(look);
    await c.setLook({ ...look });
    await c.setLook({ ...look, attention: true });
    expect(companionSetLook.mock.calls).toEqual([[look], [{ ...look, attention: true }]]);
  });

  it('does nothing outside the desktop app', async () => {
    const commands = vi.fn();
    const c = new PlatformCompanion(false, { commands });
    await c.setLook({ name: 'Guide', avatar: null, attention: true });
    expect(commands).not.toHaveBeenCalled();
  });

  it('passes the settings to the desktop shell', async () => {
    const companionConfigure = vi.fn((s: unknown) => ok(s));
    const c = new PlatformCompanion(true, { commands: async () => ({ companionConfigure }) as never });
    await expect(c.configure({ enabled: true, size: 'medium' })).resolves.toEqual({ enabled: true, size: 'medium' });
  });
});

describe('window role (PLQ-693)', () => {
  it('only the guide-chat window is the small Guide chat', async () => {
    const { windowRoleOf } = await import('./index');
    expect(windowRoleOf('guide-chat')).toBe('guide-chat');
    expect(windowRoleOf('main')).toBe('main');
    expect(windowRoleOf(undefined)).toBe('main');
  });
});
