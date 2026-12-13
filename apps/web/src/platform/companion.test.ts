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
    const listen = vi.fn();
    const c = new PlatformCompanion(false, { commands, listen });
    await c.setLook({ name: 'Guide', avatar: null, attention: true });
    c.onOpenGuide(() => {})();
    expect(commands).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });

  it('stops listening even when the listener was not registered yet', async () => {
    const un = vi.fn();
    let registered: () => void = () => {};
    const c = new PlatformCompanion(true, {
      listen: (_event, handler) => {
        registered = handler;
        return Promise.resolve(un);
      },
    });
    const seen = vi.fn();
    const stop = c.onOpenGuide(seen);
    stop();
    await Promise.resolve();
    await Promise.resolve();
    expect(un).toHaveBeenCalledOnce();
    registered();
    expect(seen).toHaveBeenCalledOnce();
  });

  it('passes the settings to the desktop shell', async () => {
    const companionConfigure = vi.fn((s: unknown) => ok(s));
    const c = new PlatformCompanion(true, { commands: async () => ({ companionConfigure }) as never });
    await expect(c.configure({ enabled: true, size: 'medium' })).resolves.toEqual({ enabled: true, size: 'medium' });
  });
});
