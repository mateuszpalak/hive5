import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AgentChainLimits, AutonomyLevel, EgressOrgPolicy, GateRuleSet } from '@hive/contracts';

const h = vi.hoisted(() => ({ role: 'admin', get: vi.fn(), put: vi.fn(), navigate: vi.fn(), workflowsOn: true, people: 3 }));

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: h.get, put: h.put },
  useSession: () => ({ user: { id: 'u1' }, org: { id: 'o1', name: 'Acme' }, projects: [{ id: 'p1', name: 'Shop' }], hasRole: (r: string) => r === 'member' || h.role === 'admin' }),
  useModuleEnabled: (id: string) => id !== 'workflows' || h.workflowsOn,
  useOrgMembers: () => ({ data: { members: Array.from({ length: h.people }, (_, i) => ({ userId: `u${i}` })) } }),
  useWsEvent: () => {},
}));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => h.navigate, Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));

import { setLocalePreference } from '@/lib/i18n';
import { SafetyWizardEntry } from './SafetyWizardEntry';

interface Stored {
  level: AutonomyLevel | null;
  brake: AgentChainLimits;
  network: EgressOrgPolicy;
  networkSaved: boolean;
  gates: GateRuleSet | null;
  projectLevel: AutonomyLevel | null;
}

const FRESH: Stored = {
  level: null,
  brake: { maxRuns: 6, maxFiveHourPercent: 15 },
  network: { enforced: true, includeDefaults: true, allow: [], agentExtraDomains: false, agentFullAccess: false },
  networkSaved: false,
  gates: null,
  projectLevel: null,
};
let db: Stored;
let failing: Set<string>;

const AT = '2026-12-29T10:00:00Z';
const setting = (scope: string, scopeId: string, level: string) => ({ id: `s-${scope}`, orgId: 'o1', scope, scopeId, userId: null, level, setBy: 'u1', setAt: AT, scopeName: 'Shop' });
const autonomy = (projectId?: string) => ({
  effective: { level: 'ask', reason: 'default', source: null },
  label: 'Ask',
  settings: [...(db.level ? [setting('org', 'o1', db.level)] : []), ...(projectId && db.projectLevel ? [setting('project', projectId, db.projectLevel)] : [])],
  editable: null,
});
const chain = () => ({ settings: { org: db.brake, orgIsDefault: false, channels: [{ channelId: 'c1', channelName: 'night', limits: { maxRuns: 2, maxFiveHourPercent: 5 } }] } });
const AGENTS = [
  { id: 'a1', name: 'Scout', network: { mode: 'full', extraDomains: [] } },
  { id: 'a2', name: 'Plain', network: { mode: 'allowlist', extraDomains: [] } },
];

const PATHS = { autonomy: '/api/agents/autonomy', brake: '/api/agents/chain-settings', network: '/api/agents/egress', gates: '/api/workflows/gate-rules' } as const;

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SafetyWizardEntry />
    </QueryClientProvider>,
  );
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const title = (name: string) => screen.findByRole('heading', { level: 3, name });
const row = (field: string) => document.querySelector<HTMLElement>(`[data-safety-row="${field}"]`)!;
const puts = () => h.put.mock.calls.map(([url]) => url as string);
const settled = () => waitFor(() => expect(button('Next').disabled).toBe(false));

async function pick(preset: string) {
  show();
  click('Set up agent safety');
  await title('How careful should agents be?');
  fireEvent.click(screen.getByRole('radio', { name: preset }));
  await settled();
  click('Next');
}
async function review(preset: string) {
  await pick(preset);
  await title('Adjust the values');
  click('Next');
  await title('Check what changes');
}

beforeEach(() => {
  setLocalePreference('en');
  vi.clearAllMocks();
  db = structuredClone(FRESH);
  failing = new Set();
  h.role = 'admin';
  h.workflowsOn = true;
  h.people = 3;
  h.get.mockImplementation(async (url: string, _schema: unknown, options?: { query?: { projectId?: string } }) => {
    if (failing.has(`GET ${url}`)) throw new Error('offline');
    if (url === PATHS.autonomy) return autonomy(options?.query?.projectId);
    if (url === PATHS.brake) return structuredClone(chain());
    if (url === PATHS.network)
      return structuredClone({
        org: db.network,
        updatedAt: db.networkSaved ? AT : null,
        projects: [{ projectId: 'p1', projectName: 'Shop', policy: {}, updatedAt: AT }],
        defaults: [],
        canManage: true,
      });
    if (url === PATHS.gates) return structuredClone({ org: db.gates && { orgId: 'o1', projectId: null, rules: db.gates, updatedBy: null, updatedAt: AT }, projects: [], canEdit: true });
    if (url === '/api/agents') return { agents: AGENTS };
    if (url === '/api/chat/channels') return { channels: [] };
    throw new Error(`unexpected GET ${url}`);
  });
  h.put.mockImplementation(async (url: string, body: never) => {
    if (failing.has(`PUT ${url}`)) throw new Error('server is down');
    if (url === PATHS.autonomy) {
      db.level = (body as { level: AutonomyLevel }).level;
      return { setting: null, view: autonomy() };
    }
    if (url === PATHS.brake) {
      db.brake = (body as { org: AgentChainLimits }).org;
      return chain();
    }
    if (url === PATHS.network) {
      db.network = body;
      db.networkSaved = true;
      return { org: db.network };
    }
    db.gates = (body as { rules: GateRuleSet }).rules;
    return { rules: { orgId: 'o1', projectId: null, rules: db.gates, updatedBy: null, updatedAt: AT } };
  });
});

afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

describe('agent safety wizard (PLQ-951)', () => {
  it('a member does not see it', () => {
    h.role = 'member';
    show();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('Careful: the review lists every value, nothing is saved before it is confirmed, then all parts are saved', async () => {
    await review('Careful');
    expect(row('level').textContent).toContain('Unchanged');
    expect(row('maxRuns').textContent).toMatch(/6.*3/);
    expect(row('maxFiveHourPercent').textContent).toMatch(/15%.*10%/);
    expect(row('restriction').textContent).toMatch(/only a default.*Allowlist, binding/);
    expect(row('independentReview').textContent).toMatch(/Not required.*Required/);
    expect(screen.queryByText('Looser than now')).toBeNull();
    expect(document.querySelectorAll('[data-safety-row]')).toHaveLength(9);
    expect(h.put).not.toHaveBeenCalled();
    click('Save changes');
    await title('Agent safety is set');
    expect(puts()).toEqual([PATHS.brake, PATHS.network, `${PATHS.gates}/org`]);
    expect(db).toMatchObject({ level: null, brake: { maxRuns: 3, maxFiveHourPercent: 10 }, network: FRESH.network, networkSaved: true, gates: { independentReview: true } });
    fireEvent.click(screen.getByRole('button', { name: /Agent network/ }));
    expect(h.navigate).toHaveBeenCalledWith({ to: '/settings', search: { tab: 'agents-network' } });
  });

  it('Balanced on a new organization changes only the level, marks it as looser, and that value can stay', async () => {
    await review('Balanced');
    expect(row('level').textContent).toMatch(/Ask.*Auto.*Looser than now/);
    expect(screen.getAllByText('Unchanged')).toHaveLength(8);
    click('Level for everyone: keep Ask');
    expect(row('level').textContent).toContain('Unchanged');
    screen.getByText('Everything is already set like this. There is nothing to save.');
    expect(h.put).not.toHaveBeenCalled();
  });

  it('a preset looser than today says so, keeps other gate rules and own domains, and never drops a stricter rule', async () => {
    db.brake = { maxRuns: 2, maxFiveHourPercent: 5 };
    db.gates = { minApprovals: 2, requiredChecks: ['build'] };
    db.network = { ...FRESH.network, allow: ['example.com'], agentFullAccess: true };
    db.networkSaved = true;
    await review('Careful');
    expect(row('maxRuns').textContent).toMatch(/2.*3.*Looser than now/);
    expect(row('minApprovals').textContent).toContain('Unchanged');
    expect(row('agentFullAccess').textContent).not.toContain('Looser');
    screen.getByText('The 1 domain added by your organization stays on the list.');
    click('Save changes');
    await title('Agent safety is set');
    expect(db.gates).toEqual({ minApprovals: 2, requiredChecks: ['build'], independentReview: true });
    expect(db.network).toMatchObject({ allow: ['example.com'], agentFullAccess: false, enforced: true });
  });

  it('never offers Full, and says what happens to an organization that has it', async () => {
    db.level = 'full';
    await pick('Custom');
    await title('What may agents do without asking?');
    const levels = within(screen.getByRole('radiogroup')).getAllByRole('radio');
    expect(levels.map((l) => l.textContent?.slice(0, 5))).toEqual(['Ask: ', 'Auto:']);
    screen.getByText(/The organization has Full saved/);
    for (const step of ['When should a chain of agents stop?', 'What may agents reach on the internet?', 'What does every gate need?', 'Check what changes']) {
      click('Next');
      await title(step);
    }
    expect(row('level').textContent).toMatch(/Full.*Auto/);
    screen.getByText(/Full for the whole organization is removed/);
    click('Save changes');
    await title('Agent safety is set');
    expect(db.level).toBe('auto');
    expect(puts()).toEqual([PATHS.autonomy]);
  });

  it('a failure in the middle says what was saved, and the retry repeats only the rest', async () => {
    failing.add(`PUT ${PATHS.network}`);
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    await review('Careful');
    click('Save changes');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not save: Agent network. server is down');
    expect(alert.textContent).toContain('Saved: Chain brake.');
    expect(scrolled.mock.contexts).toContain(alert);
    expect(alert.textContent).toContain('Not saved: Agent network, Gate rules.');
    expect(row('maxRuns').textContent).toMatch(/6.*3.*Saved/);
    failing.clear();
    h.put.mockClear();
    click('Save the rest');
    await title('Agent safety is set');
    expect(puts()).toEqual([PATHS.network, `${PATHS.gates}/org`]);
  });

  it('a value another admin changed meanwhile is not overwritten, and the review shows it', async () => {
    await review('Balanced');
    db.brake = { maxRuns: 2, maxFiveHourPercent: 15 };
    click('Save changes');
    expect((await screen.findByRole('alert')).textContent).toContain('Someone changed this while the wizard was open: Chain brake.');
    expect(h.put).not.toHaveBeenCalled();
    expect(row('maxRuns').textContent).toMatch(/^Runs without a person2Unchanged/);
    click('Save changes');
    await title('Agent safety is set');
    expect(db.brake.maxRuns).toBe(2);
    expect(db.level).toBe('auto');
  });

  it('keeps gate rules another admin added in the meantime', async () => {
    await review('Careful');
    db.gates = { requiredRoles: ['owner'] };
    click('Save changes');
    await title('Agent safety is set');
    expect(db.gates).toEqual({ requiredRoles: ['owner'], independentReview: true });
  });

  it('a save whose answer was lost counts as saved on the retry', async () => {
    await review('Balanced');
    h.put.mockImplementationOnce(async () => {
      db.level = 'auto';
      throw new Error('connection lost');
    });
    click('Save changes');
    await screen.findByText('connection lost');
    click('Save changes');
    await title('Agent safety is set');
    expect(h.put).toHaveBeenCalledTimes(1);
  });

  it('lists the exceptions that keep their own values', async () => {
    db.projectLevel = 'full';
    await review('Careful');
    await screen.findByText('Project Shop: Full');
    screen.getByText('Channel #night: 2 runs or 5% of the 5 h window');
    screen.getByText('Agent Scout: Full access, not permitted after saving, so its runs use the allowlist');
    expect(screen.queryByText(/Plain/)).toBeNull();
  });

  it('warns when nobody else could approve, and leaves gate rules out when workflows are off', async () => {
    h.people = 1;
    await review('Careful');
    screen.getByText(/Your organization has 1 person/);
    cleanup();
    h.workflowsOn = false;
    await review('Careful');
    expect(row('independentReview')).toBeNull();
    expect(h.get.mock.calls.filter(([url]) => url === PATHS.gates).length).toBe(1);
    screen.getByText(/workflows are turned off/);
  });

  it('closing with changes asks first and saves nothing; values out of range cannot continue', async () => {
    await pick('Careful');
    await title('Adjust the values');
    fireEvent.change(screen.getByLabelText('Runs without a person'), { target: { value: '0' } });
    expect(button('Next').disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Runs without a person'), { target: { value: '4' } });
    expect(button('Next').disabled).toBe(false);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await screen.findByText('Close without saving?');
    click('Close without saving');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(h.put).not.toHaveBeenCalled();
  });

  it('settings that cannot be read stop the wizard at the first step and can be read again', async () => {
    failing.add(`GET ${PATHS.network}`);
    show();
    click('Set up agent safety');
    fireEvent.click(screen.getByRole('radio', { name: 'Careful' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Could not read the current settings.');
    expect(button('Next').disabled).toBe(true);
    failing.clear();
    click('Try again');
    await settled();
  });
});
