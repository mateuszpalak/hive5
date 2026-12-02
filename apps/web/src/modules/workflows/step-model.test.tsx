import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { JsonObject, ProviderInfo } from '@hive/contracts';
import type { HiveFlowNode } from './graph-utils';
import type { Catalog } from './types';

/** PLQ-539: the provider and model pickers of an agent step (no free-text model any more). */

const providers = [
  {
    id: 'claude',
    name: 'Claude',
    available: true,
    models: [
      { id: 'sonnet', label: 'Claude Sonnet' },
      { id: 'opus', label: 'Claude Opus' },
    ],
  },
  {
    id: 'codex',
    name: 'Codex',
    available: true,
    models: [
      { id: 'default', label: 'Default Codex model' },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' },
    ],
  },
  { id: 'gemini', name: 'Gemini', available: false, models: [] },
] as unknown as ProviderInfo[];
vi.mock('./api', () => ({ useProviders: () => ({ data: providers }) }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<typeof import('@/lib/shortcuts')>('@/lib/shortcuts')),
  useSession: () => ({ user: { id: 'u1' }, hasRole: () => true }),
  RunnerSelect: () => null,
  ServerSandboxWarning: () => null,
}));

const { NodeConfigPanel } = await import('./ConfigPanel');

afterEach(cleanup);

const catalog = {
  agents: [{ id: 'a1', slug: 'code-reviewer', name: 'Code Reviewer', avatar: null, role: '', status: 'idle', provider: 'claude', model: 'sonnet' }],
  members: [],
  actions: [],
} as unknown as Catalog;

function panel(config: JsonObject) {
  const node: HiveFlowNode = { id: 'review', type: 'hive', position: { x: 0, y: 0 }, data: { kind: 'agent', label: 'Review', config: { agentSlug: 'code-reviewer', instruction: 'x', ...config } } };
  const onChange = vi.fn();
  render(<NodeConfigPanel node={node} catalog={catalog} nodeIds={['review', 'code']} incomingCount={1} onChange={onChange} onDelete={vi.fn()} onClose={vi.fn()} />);
  return { onChange, provider: screen.getByLabelText('Dostawca') as HTMLSelectElement, model: screen.getByLabelText('Model') as HTMLSelectElement };
}

const options = (s: HTMLSelectElement) => [...s.options].map((o) => o.textContent);

describe('agent step provider and model (PLQ-539)', () => {
  it("defaults to the agent's settings and lists only available providers", () => {
    const { provider, model } = panel({});
    expect(provider.value).toBe('');
    expect(options(provider)).toEqual(['Ustawienie agenta (Claude)', 'Claude', 'Codex']);
    expect(options(model)).toEqual(['Ustawienie agenta (Claude Sonnet)', 'Claude Sonnet', 'Claude Opus']);
  });

  it('switching the provider clears the model; the list shows that provider models', () => {
    const { onChange, provider } = panel({ model: 'opus' });
    fireEvent.change(provider, { target: { value: 'codex' } });
    const last = onChange.mock.calls.at(-1)![0] as { config: JsonObject };
    expect(last.config).toMatchObject({ provider: 'codex' });
    expect(last.config).not.toHaveProperty('model');
    cleanup();
    const again = panel({ provider: 'codex' });
    expect(options(again.model)).toEqual(['Zalecany model dostawcy', 'Default Codex model', 'GPT-6.2-Sol']);
  });

  it('keeps a stored model the provider does not list (old free-text values stay visible)', () => {
    const { model } = panel({ model: 'claude-opus-4-1' });
    expect(model.value).toBe('claude-opus-4-1');
    expect(options(model)).toContain('claude-opus-4-1');
  });
});

describe('agent step reviewer (PLQ-540)', () => {
  it('"Reviewers below" starts with "different from the author", clears and locks the provider and model', () => {
    const { onChange } = panel({ provider: 'codex', model: 'gpt-6.2-sol' });
    fireEvent.change(screen.getByLabelText('Code review'), { target: { value: 'list' } });
    const last = onChange.mock.calls.at(-1)![0] as { config: JsonObject };
    expect(last.config['reviewers']).toEqual([{ kind: 'different_from_author' }]);
    expect(last.config).not.toHaveProperty('provider');
    expect(last.config).not.toHaveProperty('model');
    cleanup();
    const locked = panel({ reviewers: [{ kind: 'different_from_author' }] });
    expect(locked.provider.disabled).toBe(true);
    expect(locked.model.disabled).toBe(true);
    expect(options(screen.getByLabelText('Kod napisał krok') as HTMLSelectElement)).toEqual(['Automatycznie (kroki w worktree zadania)', 'code']);
  });

  it('"No reviewer rule" stores an empty list and hides the author step', () => {
    const { onChange } = panel({});
    fireEvent.change(screen.getByLabelText('Code review'), { target: { value: 'off' } });
    expect((onChange.mock.calls.at(-1)![0] as { config: JsonObject }).config['reviewers']).toEqual([]);
    cleanup();
    panel({ reviewers: [] });
    expect(screen.queryByLabelText('Kod napisał krok')).toBeNull();
  });
});

describe('several reviewers on a step (PLQ-541)', () => {
  it('adds reviewers up to 3, shows the cost hint and stores the specs', () => {
    const { onChange } = panel({ reviewers: [{ kind: 'different_from_author' }] });
    expect(screen.queryByText(/koszt jednej recenzji/)).toBeNull();
    fireEvent.click(screen.getByText('Dodaj recenzenta'));
    expect((onChange.mock.calls.at(-1)![0] as { config: JsonObject }).config['reviewers']).toEqual([{ kind: 'different_from_author' }, { kind: 'different_from_author' }]);
    cleanup();
    const two = panel({ reviewers: [{ kind: 'different_from_author' }, { kind: 'model', provider: 'codex', model: 'gpt-6.2-sol' }] });
    expect(screen.getByText(/≈ 2× koszt jednej recenzji/)).toBeTruthy();
    const second = screen.getByLabelText('Recenzent 2') as HTMLSelectElement;
    expect(second.value).toBe('codex/gpt-6.2-sol');
    fireEvent.change(second, { target: { value: 'claude/opus' } });
    expect((two.onChange.mock.calls.at(-1)![0] as { config: JsonObject }).config['reviewers']).toEqual([{ kind: 'different_from_author' }, { kind: 'model', provider: 'claude', model: 'opus' }]);
    fireEvent.click(screen.getByLabelText('Usuń recenzenta 1'));
    expect((two.onChange.mock.calls.at(-1)![0] as { config: JsonObject }).config['reviewers']).toEqual([{ kind: 'model', provider: 'codex', model: 'gpt-6.2-sol' }]);
    cleanup();
    panel({ reviewers: new Array(3).fill({ kind: 'different_from_author' }) });
    expect(screen.queryByText('Dodaj recenzenta')).toBeNull();
    expect(screen.getByText(/≈ 3× koszt/)).toBeTruthy();
  });
});
