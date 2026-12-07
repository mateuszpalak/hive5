import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { setLocalePreference } from '@/lib/i18n';

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/composer-options')),
  api: { get: vi.fn() },
  lazyRecord: (keys: string[], f: (k: string) => string) => Object.fromEntries(keys.map((k) => [k, f(k)])),
  useServerCapability: () => true,
  useSession: () => ({ user: { id: 'me' }, org: { id: 'o' } }),
}));
vi.mock('@tanstack/react-query', async (orig) => ({
  ...(await orig<object>()),
  useQuery: () => ({ data: { label: 'Ask · default', effective: { level: 'ask' } } }),
}));

const { WhereRow } = await import('./composer-context');
const { BarToggle } = await import('./composer-tools');
const { RunAutonomyChip } = await import('./autonomy');

afterEach(() => {
  cleanup();
  setLocalePreference('en');
});

describe('D84: the agent page start field uses the chat composer parts', () => {
  it('the where row offers the server only in the transitional server mode', () => {
    setLocalePreference('en');
    const onDevice = vi.fn();
    const devices = [{ id: 'd1', name: 'MacBook', online: true }];
    const { rerender } = render(<WhereRow project={{ name: 'Shop' }} repos={[]} repoId={undefined} onRepo={vi.fn()} devices={devices} runnerTarget={undefined} onDevice={onDevice} />);
    fireEvent.click(screen.getByTestId('context-device'));
    expect(screen.queryByRole('menuitem', { name: /Hive5 server/ })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: /MacBook/ }));
    expect(onDevice).toHaveBeenLastCalledWith('device:d1');

    rerender(<WhereRow project={{ name: 'Shop' }} repos={[]} repoId={undefined} onRepo={vi.fn()} devices={[]} runnerTarget="server" onDevice={onDevice} server={{ label: 'Hive5 server' }} />);
    expect(screen.getByTestId('context-device').textContent).toContain('Hive5 server');
    fireEvent.click(screen.getByTestId('context-device'));
    fireEvent.click(screen.getByRole('menuitem', { name: /Preferred device/ }));
    expect(onDevice).toHaveBeenLastCalledWith(undefined);
  });

  it('a toggle chip switches, a fixed one does not', () => {
    const onToggle = vi.fn();
    const { rerender } = render(<BarToggle icon={<svg />} label="Wait for me" on={false} title="t" testId="chip" onToggle={onToggle} />);
    fireEvent.click(screen.getByTestId('chip'));
    expect(onToggle).toHaveBeenCalledTimes(1);
    rerender(<BarToggle icon={<svg />} label="Plan" on fixed title="always" keys="⇧Tab" testId="chip" onToggle={onToggle} />);
    expect(screen.getByTestId('chip').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('chip').textContent).not.toContain('⇧Tab');
    fireEvent.click(screen.getByTestId('chip'));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('the level of one run: the inherited level, or Ask / Auto / Full', () => {
    const onChange = vi.fn();
    const { rerender } = render(<RunAutonomyChip value="" onChange={onChange} place={{ agentId: 'a1' }} />);
    expect(screen.getByTestId('start-autonomy').textContent).toContain('Ask · default');
    fireEvent.click(screen.getByTestId('start-autonomy'));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Full/ }));
    expect(onChange).toHaveBeenLastCalledWith('full');
    rerender(<RunAutonomyChip value="full" onChange={onChange} place={{ agentId: 'a1' }} />);
    expect(screen.getByTestId('start-autonomy').textContent).toContain('Full');
  });
});
