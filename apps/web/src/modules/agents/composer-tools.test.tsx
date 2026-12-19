import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { ComposerToolsSlotProps } from '@/shell';
import { setLocalePreference } from '@/lib/i18n';

let agent: { id: string; name: string; model: string; provider: string; planFirst?: boolean } | undefined;
let channelDefault = false;
let providerCanPlan = true;
let serverPlans = true;
let compact = false;
const openInMainWindow = vi.fn(async (_path: string) => {});

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/composer-options')),
  useCompactChrome: () => compact,
  openInMainWindow: (path: string) => openInMainWindow(path),
}));
vi.mock('@tanstack/react-router', () => ({ Link: ({ children, title }: { children: ReactNode; title?: string }) => <a title={title}>{children}</a> }));
vi.mock('./api', () => ({ useAgent: (id?: string) => ({ data: id && agent ? { agent } : undefined }), useProviders: () => ({ data: [] }) }));
vi.mock('./autonomy', () => ({ useAutonomy: () => ({ data: { label: 'Auto' } }), AutonomyButton: ({ title }: { title: string }) => <button type="button">{`autonomy: ${title}`}</button> }));
vi.mock('./composer-context', () => ({
  useComposerDeviceName: () => 'MacBook',
  ComposerWhere: ({ continuedSession }: { continuedSession?: boolean }) => (continuedSession ? null : <span data-testid="where">where</span>),
}));
vi.mock('./plan-first', () => ({
  usePlanFirstSupported: () => serverPlans,
  useChannelPlanFirst: (_id: string, enabled: boolean) => ({ data: enabled ? { planFirst: channelDefault } : undefined }),
  providerPlanSupport: () => ({ status: providerCanPlan ? 'supported' : 'unsupported', reason: 'no plan mode' }),
}));

const { ComposerAgentTools } = await import('./composer-tools');
const { composerOptions } = await import('@/lib/composer-options');

const props = (patch: Partial<ComposerToolsSlotProps> = {}): ComposerToolsSlotProps => ({
  channelId: 'c1',
  channelName: 'shop',
  composerKey: 'c1:',
  direct: false,
  agentId: null,
  canWrite: true,
  archived: false,
  ...patch,
});

afterEach(() => {
  cleanup();
  composerOptions.clear('c1:');
  agent = undefined;
  channelDefault = false;
  providerCanPlan = true;
  serverPlans = true;
  compact = false;
  openInMainWindow.mockClear();
  setLocalePreference('en');
});

describe('D82: agent controls in the composer bar', () => {
  it('a channel: "Plan" for the next message, the autonomy level of the channel; ⇧Tab is offered while it is on screen', () => {
    setLocalePreference('en');
    render(<ComposerAgentTools {...props()} />);
    const plan = screen.getByTestId('composer-plan');
    expect(plan.getAttribute('aria-pressed')).toBe('false');
    expect(plan.textContent).toContain('Plan');
    expect(composerOptions.planAvailable('c1:')).toBe(true);
    fireEvent.click(plan);
    expect(composerOptions.get('c1:').planFirst).toBe(true);
    expect(screen.getByTestId('composer-plan').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'autonomy: Autonomy level in #shop' })).toBeTruthy();
    cleanup();
    expect(composerOptions.planAvailable('c1:')).toBe(false);
  });

  it('a channel that always plans first shows "Plan" on and fixed; nothing to toggle', () => {
    channelDefault = true;
    render(<ComposerAgentTools {...props()} />);
    const plan = screen.getByTestId('composer-plan');
    expect(plan.getAttribute('aria-pressed')).toBe('true');
    expect(plan.getAttribute('aria-disabled')).toBe('true');
    expect(plan.getAttribute('title')).toContain('channel settings');
    fireEvent.click(plan);
    expect(composerOptions.get('c1:').planFirst).toBe(false);
    expect(composerOptions.planAvailable('c1:')).toBe(false);
  });

  it('a DM with an agent: the agent default, its model; no "Plan" when its provider cannot plan', () => {
    agent = { id: 'a1', name: 'Kodzik', model: 'sonnet', provider: 'claude', planFirst: true };
    render(<ComposerAgentTools {...props({ direct: true, agentId: 'a1' })} />);
    expect(screen.getByTestId('composer-plan').getAttribute('title')).toBe('Kodzik always plans first (agent settings)');
    expect(screen.getByText('sonnet').closest('a')?.getAttribute('title')).toContain('Model of Kodzik: sonnet');
    expect(screen.getByRole('button', { name: 'autonomy: Autonomy level in this conversation' })).toBeTruthy();
    cleanup();

    agent = { id: 'a1', name: 'Codex', model: 'gpt', provider: 'codex' };
    providerCanPlan = false;
    render(<ComposerAgentTools {...props({ direct: true, agentId: 'a1' })} />);
    expect(screen.queryByTestId('composer-plan')).toBeNull();
    expect(screen.getByText('gpt')).toBeTruthy();
  });

  it('no "Plan" without the server feature or the right to write; no autonomy chip when archived', () => {
    serverPlans = false;
    render(<ComposerAgentTools {...props()} />);
    expect(screen.queryByTestId('composer-plan')).toBeNull();
    cleanup();
    serverPlans = true;
    render(<ComposerAgentTools {...props({ canWrite: false, archived: true })} />);
    expect(screen.queryByTestId('composer-plan')).toBeNull();
    expect(screen.queryByRole('button', { name: /autonomy/ })).toBeNull();
  });

  it('PLQ-627: the same set in a channel, a DM with an agent and a group DM: Plan, where, autonomy (model only with a DM agent)', () => {
    agent = { id: 'a1', name: 'Kodzik', model: 'sonnet', provider: 'claude' };
    for (const p of [props(), props({ direct: true, agentId: 'a1' }), props({ direct: true })]) {
      render(<ComposerAgentTools {...p} />);
      expect(screen.getByTestId('composer-plan')).toBeTruthy();
      expect(screen.getByTestId('where')).toBeTruthy();
      expect(screen.getByRole('button', { name: /autonomy/ })).toBeTruthy();
      expect(screen.queryByText('sonnet') !== null).toBe(p.agentId === 'a1');
      cleanup();
    }
    render(<ComposerAgentTools {...props({ continuedSession: true })} />);
    expect(screen.queryByTestId('where')).toBeNull();
  });
});

describe('Guide window: one settings button instead of the chip row (PLQ-800)', () => {
  it('the full app keeps the chip row and no settings button', () => {
    render(<ComposerAgentTools {...props()} />);
    expect(screen.getByTestId('composer-plan')).toBeTruthy();
    expect(screen.queryByTestId('composer-settings')).toBeNull();
  });

  it('the Guide window shows one button whose tooltip names the current choice; the popover holds the same controls and opens the chat in Hive5', () => {
    compact = true;
    setLocalePreference('en');
    render(<ComposerAgentTools {...props({ direct: true })} />);
    const button = screen.getByTestId('composer-settings');
    expect(button.getAttribute('title')).toBe('Message settings: Plan off · Auto · MacBook');
    const panel = screen.getByTestId('composer-settings-panel').parentElement as HTMLElement;
    expect(panel.hidden).toBe(true);
    fireEvent.click(button);
    expect(panel.hidden).toBe(false);
    fireEvent.click(screen.getByTestId('composer-plan'));
    expect(screen.getByTestId('composer-settings').getAttribute('title')).toBe('Message settings: Plan on · Auto · MacBook');
    expect(screen.getByTestId('where')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open in Hive5' }));
    expect(openInMainWindow).toHaveBeenCalledWith('/chat/c1');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(panel.hidden).toBe(true);
  });
});
