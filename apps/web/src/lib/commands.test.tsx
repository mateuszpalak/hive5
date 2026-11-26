import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { onOpenCommandPalette, openCommandPalette, registerPaletteCommands, registeredPaletteCommands, usePaletteCommands } from './commands';

afterEach(cleanup);

describe('palette command registry', () => {
  it('registers, replaces and unregisters by source', () => {
    const off = registerPaletteCommands('a', [{ id: 'a.1', label: 'Jeden' }]);
    registerPaletteCommands('b', [{ id: 'b.1', label: 'Dwa' }]);
    expect(registeredPaletteCommands().map((c) => c.id)).toEqual(['a.1', 'b.1']);
    off();
    expect(registeredPaletteCommands().map((c) => c.id)).toEqual(['b.1']);
    registerPaletteCommands('b', [])();
    expect(registeredPaletteCommands()).toEqual([]);
  });

  it('usePaletteCommands registers while mounted and calls the latest run', () => {
    const calls: string[] = [];
    function Screen({ name }: { name: string }) {
      usePaletteCommands('screen', [{ id: 'screen.go', label: 'Idź', run: () => void calls.push(name) }]);
      return null;
    }
    const view = render(<Screen name="pierwszy" />);
    view.rerender(<Screen name="drugi" />);
    const cmd = registeredPaletteCommands().find((c) => c.id === 'screen.go')!;
    void cmd.run!({ navigate: () => {}, close: () => {} });
    expect(calls).toEqual(['drugi']);
    view.unmount();
    expect(registeredPaletteCommands()).toEqual([]);
  });

  it('openCommandPalette notifies the host', () => {
    const fn = vi.fn();
    const off = onOpenCommandPalette(fn);
    openCommandPalette('new-message');
    off();
    openCommandPalette();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith('new-message');
  });
});
