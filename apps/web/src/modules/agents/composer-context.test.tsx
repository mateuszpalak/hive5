import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComposerToolsSlotProps } from '@/shell';
import { setLocalePreference } from '@/lib/i18n';

const ME = 'u-me';
const MAC = '11111111-1111-4111-8111-111111111111';
const VPS = '22222222-2222-4222-8222-222222222222';
const BOBS = '33333333-3333-4333-8333-333333333333';
let repos: { id: string; name: string; primary?: boolean }[] = [];
/** PLQ-620: what my devices reported about their Claude login */
let claudeDevices: { deviceId: string; name: string; online: boolean; loggedIn: boolean | null; account?: { email: string }; checkedAt: null }[] = [];

vi.mock('./api', () => ({ useProviderStatus: () => ({ data: { provider: 'claude', connected: true, checkedAt: '', source: 'devices', devices: claudeDevices } }) }));

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/composer-options')),
  useSession: () => ({
    user: { id: ME },
    project: { id: 'p-current', name: 'Current' },
    projects: [
      { id: 'p-shop', name: 'Shop' },
      { id: 'p-current', name: 'Current' },
    ],
  }),
  useServerCapability: () => true,
  useProjectRepos: (projectId: string | null) => ({ repos: projectId ? repos : [], isLoading: false }),
  useRunnerDeviceList: () => ({
    data: [
      { id: MAC, name: 'MacBook', ownerId: ME, online: true, revokedAt: null },
      { id: VPS, name: 'VPS', ownerId: ME, online: false, revokedAt: null },
      { id: BOBS, name: 'Bob laptop', ownerId: 'bob', online: true, revokedAt: null },
    ],
  }),
}));

const { ComposerWhere, savedWhere } = await import('./composer-context');
const { composerOptions } = await import('@/lib/composer-options');

const props = (patch: Partial<ComposerToolsSlotProps> = {}): ComposerToolsSlotProps => ({
  channelId: 'c1',
  channelName: 'shop',
  composerKey: 'c1:',
  direct: false,
  agentId: null,
  canWrite: true,
  archived: false,
  projectId: 'p-shop',
  ...patch,
});

beforeEach(() => {
  localStorage.clear();
  savedWhere.reset();
  repos = [
    { id: 'r-web', name: 'shop-web', primary: true },
    { id: 'r-api', name: 'shop-api' },
  ];
  claudeDevices = [];
  setLocalePreference('en');
});
afterEach(() => {
  cleanup();
  composerOptions.clear('c1:');
});

describe('PLQ-627 (D83): where the agents work, as chips in the composer bar', () => {
  it('shows "Automatic" and "Preferred device", no project; only my own devices are offered', () => {
    render(<ComposerWhere {...props()} />);
    expect(screen.queryByTestId('context-project')).toBeNull();
    expect(screen.queryByText('Shop')).toBeNull();
    expect(screen.getByTestId('context-repo').textContent).toContain('Automatic');
    expect(screen.getByTestId('context-device').textContent).toContain('Preferred device');
    fireEvent.click(screen.getByTestId('context-device'));
    const items = screen.getAllByRole('menuitem').map((i) => i.textContent);
    expect(items.some((x) => x?.includes('MacBook'))).toBe(true);
    expect(items.some((x) => x?.includes('VPS'))).toBe(true);
    expect(items.some((x) => x?.includes('Bob laptop'))).toBe(false);
    expect(composerOptions.get('c1:')).toEqual({ planFirst: false });
  });

  it('a picked device and repository go with the next messages and are kept for the conversation', () => {
    render(<ComposerWhere {...props()} />);
    fireEvent.click(screen.getByTestId('context-device'));
    fireEvent.click(screen.getByRole('menuitem', { name: /VPS/ }));
    fireEvent.click(screen.getByTestId('context-repo'));
    fireEvent.click(screen.getByRole('menuitem', { name: /shop-api/ }));
    expect(screen.getByTestId('context-device').textContent).toContain('VPS');
    expect(screen.getByTestId('context-device').textContent).toContain('offline');
    expect(composerOptions.get('c1:')).toEqual({ planFirst: false, runnerTarget: `device:${VPS}`, repoId: 'r-api' });
    // "Plan" is per message, the place stays
    composerOptions.set('c1:', { planFirst: true });
    composerOptions.clear('c1:');
    expect(composerOptions.get('c1:')).toEqual({ planFirst: false, runnerTarget: `device:${VPS}`, repoId: 'r-api' });

    cleanup();
    expect(composerOptions.get('c1:').runnerTarget).toBeUndefined();
    savedWhere.reset(); // read back from localStorage, like after a reload
    render(<ComposerWhere {...props()} />);
    expect(composerOptions.get('c1:')).toMatchObject({ runnerTarget: `device:${VPS}`, repoId: 'r-api' });
    // another conversation starts automatic
    cleanup();
    render(<ComposerWhere {...props({ channelId: 'c2', composerKey: 'c2:' })} />);
    expect(composerOptions.get('c2:').runnerTarget).toBeUndefined();
  });

  it('a stored device or repository that is gone falls back to automatic; a DM uses my current project', () => {
    savedWhere.set(ME, 'c1', { runnerTarget: `device:${BOBS}`, repoId: 'r-removed' });
    render(<ComposerWhere {...props()} />);
    expect(composerOptions.get('c1:')).toEqual({ planFirst: false });
    expect(screen.getByTestId('context-repo').textContent).toContain('Automatic');
    cleanup();
    repos = [];
    render(<ComposerWhere {...props({ projectId: null, direct: true })} />);
    expect(screen.queryByTestId('context-repo')).toBeNull();
    expect(screen.getByTestId('context-device')).toBeTruthy();
  });

  it('a continued Claude Code tab runs where it lives: no chips and no stored place goes with the message', () => {
    savedWhere.set(ME, 'c1', { runnerTarget: `device:${MAC}`, repoId: 'r-web' });
    const { container } = render(<ComposerWhere {...props({ continuedSession: true })} />);
    expect(container.textContent).toBe('');
    expect(composerOptions.get('c1:')).toEqual({ planFirst: false });
  });

  it('nothing when I cannot write here', () => {
    const { container } = render(<ComposerWhere {...props({ canWrite: false })} />);
    expect(container.textContent).toBe('');
  });

  it('PLQ-620 (D85): with two Claude accounts on my devices, the device says which one pays', () => {
    const login = (deviceId: string, name: string, email: string) => ({ deviceId, name, online: true, loggedIn: true, account: { email }, checkedAt: null });
    claudeDevices = [login(MAC, 'MacBook', 'me@work.example'), login(VPS, 'VPS', 'me@home.example')];
    render(<ComposerWhere {...props()} />);
    expect(screen.queryByTestId('context-device-account')).toBeNull(); // "Preferred device": no device chosen
    fireEvent.click(screen.getByTestId('context-device'));
    expect(screen.getByRole('menuitem', { name: /VPS/ }).textContent).toContain('me@home.example');
    fireEvent.click(screen.getByRole('menuitem', { name: /VPS/ }));
    expect(screen.getByTestId('context-device-account').textContent).toBe('me@home.example');
    expect(screen.getByTestId('context-device').getAttribute('title')).toBe('Runs on VPS pay from the Claude account me@home.example');
  });

  it('PLQ-620: one Claude account on all my devices is not repeated next to the device', () => {
    claudeDevices = [MAC, VPS].map((deviceId) => ({ deviceId, name: deviceId, online: true, loggedIn: true, account: { email: 'me@work.example' }, checkedAt: null }));
    render(<ComposerWhere {...props()} />);
    fireEvent.click(screen.getByTestId('context-device'));
    fireEvent.click(screen.getByRole('menuitem', { name: /MacBook/ }));
    expect(screen.queryByTestId('context-device-account')).toBeNull();
  });
});
