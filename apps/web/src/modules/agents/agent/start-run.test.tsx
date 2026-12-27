import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AgentDetails } from '../types';

const mutate = vi.fn();
let runEnd: { mode: 'wait' | 'end' } | undefined;
let networkException: string | null = null;
const device = { id: 'd1', name: 'MacBook', online: false, revokedAt: null, ownerId: 'me' };

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn(), useRouterState: () => false, Link: ({ children }: { children: unknown }) => children }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await import('@/app/DecideAndReport')),
  ...(await import('@/app/decide-and-report.messages')),
  useSession: () => ({ user: { id: 'me' }, org: { id: 'o1', role: 'member' }, project: null, settings: { runEnd }, hasRole: () => false }),
  useRunnerDeviceList: () => ({ data: [device] }),
  RunnerSettingsLink: () => <a href="/settings">Settings</a>,
}));
vi.mock('../api', () => ({
  useAgentOptions: () => ({ data: undefined }),
  useStartRun: () => ({ mutate, isPending: false }),
  useProviderStatus: () => ({ data: undefined }),
  useAgent: () => ({}),
  useProviders: () => ({}),
}));
vi.mock('../autonomy', () => ({ RunAutonomyChip: () => null }));
vi.mock('../network', () => ({ AgentNetworkSummary: () => <p>network line</p>, useAgentNetworkException: () => networkException }));

import { StartRun } from './StartRun';

const agent = { id: 'a1', name: 'Tester', provider: 'claude', model: 'sonnet', planFirst: false } as unknown as AgentDetails;
const options = () => screen.getByRole('button', { name: /^Opcje/ });
const delegate = () => {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Do it' } });
  fireEvent.click(screen.getByTestId('start-run'));
  return mutate.mock.calls[0]?.[0] as unknown;
};

beforeEach(() => {
  runEnd = undefined;
  networkException = null;
  mutate.mockReset();
});
afterEach(cleanup);

describe('start run options fold', () => {
  it('is closed and says nothing more while every option is at its default', () => {
    render(<StartRun agent={agent} />);
    expect(options().getAttribute('aria-expanded')).toBe('false');
    expect(options().textContent).toBe('Opcje');
    expect(screen.queryByTestId('start-wait-for-me')).toBeNull();
    expect(delegate()).toEqual({ prompt: 'Do it' });
  });

  it('names every changed option, also after closing, and sends them', () => {
    render(<StartRun agent={agent} />);
    fireEvent.click(options());
    fireEvent.click(screen.getByTestId('start-wait-for-me'));
    fireEvent.click(screen.getByTestId('context-device'));
    fireEvent.click(screen.getByRole('menuitem', { name: /MacBook/ }));
    fireEvent.click(screen.getByRole('switch', { name: 'Decyduj i raportuj' }));
    fireEvent.click(options());
    expect(options().textContent).toBe('Opcje: Czekaj na mnie · Działa na: MacBook (offline) · Decyduj i raportuj');
    expect(delegate()).toMatchObject({ prompt: 'Do it', runnerTarget: 'device:d1', waitForMe: true, longFlow: { mode: 'decide_and_report' } });
  });

  it('names a network that is not the default and a personal "wait" default turned off', () => {
    runEnd = { mode: 'wait' };
    networkException = 'Sieć: Pełny dostęp';
    render(<StartRun agent={agent} />);
    expect(options().textContent).toBe('Opcje: Czekaj na mnie · Sieć: Pełny dostęp');
    fireEvent.click(options());
    fireEvent.click(screen.getByTestId('start-wait-for-me'));
    expect(options().textContent).toBe('Opcje: Nie czeka na mnie · Sieć: Pełny dostęp');
  });
});
