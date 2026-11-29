import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AgentApproval, AgentPermissionRule, PermissionRuleOptions } from '@hive/contracts';

const post = vi.fn();
const get = vi.fn();
const del = vi.fn();
let capability: boolean | null = true;
let admin = false;
vi.mock('@/shell', () => ({
  api: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a), delete: (...a: unknown[]) => del(...a) },
  useSession: () => ({ user: { id: 'u1', name: 'Ala' }, org: { id: 'o1' }, hasRole: (r: string) => r === 'admin' && admin }),
  useServerCapability: () => capability,
}));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));

import { ApprovalCard } from './ApprovalCard';
import { ApprovalOutcomeLine } from './ApprovalCard';
import { AgentPermissionRulesCard, PermissionRulesPanel } from './permission-rules';

const base: AgentApproval = {
  id: 'ap1',
  runId: 'r1',
  agentId: 'ag1',
  orgId: 'o1',
  actingUserId: 'u1',
  kind: 'tool',
  title: 'Uruchomienie polecenia: npm test -- --watch=false',
  detail: '',
  tool: 'Bash',
  input: { command: 'npm test -- --watch=false' },
  status: 'pending',
  decidedBy: null,
  comment: null,
  createdAt: new Date().toISOString(),
  decidedAt: null,
};

const eligible: PermissionRuleOptions = {
  eligible: true,
  proposals: [
    {
      key: 'bash_exact:npm test -- --watch=false',
      kind: 'bash_exact',
      pattern: 'npm test -- --watch=false',
      label: 'npm test -- --watch=false',
      allows: 'Agent uruchomi bez pytania dokładnie to polecenie: npm test -- --watch=false',
    },
    { key: 'bash_prefix:npm test', kind: 'bash_prefix', pattern: 'npm test', label: 'npm test …', allows: 'Agent uruchomi bez pytania „npm test” z dowolnymi argumentami.' },
  ],
  scopes: ['agent', 'project'],
  canApplyToEveryone: false,
};

const rule = (over: Partial<AgentPermissionRule> = {}): AgentPermissionRule => ({
  id: 'rule1',
  orgId: 'o1',
  agentId: 'ag1',
  projectId: 'p1',
  scope: 'agent',
  appliesToUserId: 'u1',
  kind: 'bash_prefix',
  pattern: 'npm test',
  label: 'npm test …',
  createdBy: 'u1',
  createdAt: new Date().toISOString(),
  sourceApprovalId: 'ap0',
  useCount: 3,
  lastUsedAt: new Date().toISOString(),
  agentName: 'Tester',
  projectName: 'Sklep',
  createdByName: 'Ala',
  appliesToName: 'Ala',
  ...over,
});

let options: PermissionRuleOptions = eligible;
let rules: AgentPermissionRule[] = [];

const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

beforeEach(() => {
  capability = true;
  admin = false;
  options = eligible;
  rules = [
    rule(),
    rule({
      id: 'rule2',
      agentId: null,
      scope: 'project',
      kind: 'mcp_tool',
      pattern: 'mcp__linear__get_issue',
      label: 'linear/get_issue',
      appliesToUserId: null,
      appliesToName: null,
      useCount: 0,
      lastUsedAt: null,
    }),
  ];
  get.mockImplementation(async (url: string) => {
    if (url === '/api/agents') return { agents: [{ id: 'ag1', name: 'Tester', ownerId: null, authorId: 'u1', avatar: null }] };
    if (url.endsWith('/rule-options')) return { options };
    if (url === '/api/agents/permission-rules') return { rules };
    return { approvals: [] };
  });
  post.mockImplementation(async (_url: string, body: { decision: string; rule?: { key: string } }) => ({
    approval: { ...base, status: 'approved' },
    ...(body.rule ? { rule: rule({ pattern: body.rule.key.split(':')[1]!, label: 'npm test …' }) } : {}),
    lesson: null,
  }));
  del.mockImplementation(async () => ({ rule: rule() }));
});
afterEach(() => {
  cleanup();
  post.mockReset();
  get.mockReset();
  del.mockReset();
});

describe('„Zawsze pozwalaj na…” on the approval card', () => {
  it('offers the narrowest rule first, lets me widen it a notch and pick the scope, then approves with the rule', async () => {
    const onDecided = vi.fn();
    wrap(<ApprovalCard approval={base} onDecided={onDecided} />);
    fireEvent.click(screen.getByRole('button', { name: /Zawsze pozwalaj na/ }));
    const exact = await screen.findByRole('radio', { name: /npm test -- --watch=false/ });
    expect(exact).toHaveProperty('checked', true);
    expect(screen.getByText(/dokładnie to polecenie/)).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/api/agents/approvals/ap1/rule-options');

    fireEvent.click(screen.getByRole('radio', { name: /npm test …/ }));
    fireEvent.click(screen.getByRole('radio', { name: /Wszyscy agenci w tym projekcie/ }));
    expect(screen.queryByText(/Także w przebiegach innych osób/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Zatwierdź i zapamiętaj/ }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/approvals/ap1', { decision: 'approve', rule: { key: 'bash_prefix:npm test', scope: 'project' } }));
    await waitFor(() => expect(onDecided).toHaveBeenCalledWith('approve'));
  });

  it('admins may extend the rule to everyone; the project scope is disabled for runs without a project', async () => {
    admin = true;
    options = { ...eligible, scopes: ['agent'], canApplyToEveryone: true };
    wrap(<ApprovalCard approval={base} />);
    fireEvent.click(screen.getByRole('button', { name: /Zawsze pozwalaj na/ }));
    const project = await screen.findByRole('radio', { name: /Wszyscy agenci w tym projekcie/ });
    expect(project).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Także w przebiegach innych osób/ }));
    fireEvent.click(screen.getByRole('button', { name: /Zatwierdź i zapamiętaj/ }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/api/agents/approvals/ap1', { decision: 'approve', rule: { key: 'bash_exact:npm test -- --watch=false', scope: 'agent', forEveryone: true } }),
    );
  });

  it('explains why no rule is possible and goes back to the normal decision', async () => {
    options = { eligible: false, reason: 'Plik jest poza katalogiem roboczym przebiegu — zawsze wymaga zgody.' };
    wrap(<ApprovalCard approval={{ ...base, tool: 'Edit', input: { file_path: '/etc/hosts' } }} />);
    fireEvent.click(screen.getByRole('button', { name: /Zawsze pozwalaj na/ }));
    expect(await screen.findByText(/poza katalogiem roboczym/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Wróć' }));
    expect(screen.getByRole('button', { name: /Zatwierdź/ })).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('is hidden for high-risk calls, agent requests, people who may not decide and old servers', () => {
    const cases: { approval: AgentApproval; cap?: boolean | null }[] = [
      { approval: { ...base, id: 'h', input: { command: 'git push --force origin main' }, title: 'push' } },
      { approval: { ...base, id: 'q', kind: 'request', tool: null, input: null, title: 'Czy mogę wysłać e-mail?' } },
      { approval: { ...base, id: 'o', actingUserId: 'someone-else' } },
      { approval: base, cap: false },
    ];
    for (const c of cases) {
      capability = c.cap ?? true;
      const { unmount } = wrap(<ApprovalCard approval={c.approval} />);
      expect(screen.queryByRole('button', { name: /Zawsze pozwalaj na/ }), c.approval.id).toBeNull();
      unmount();
    }
  });

  it('a decided approval that a rule allowed says so', () => {
    wrap(<ApprovalOutcomeLine approval={{ ...base, status: 'approved', ruleId: 'rule1', decidedAt: new Date().toISOString() }} />);
    expect(screen.getByText('Dozwolone regułą')).toBeTruthy();
  });
});

describe('„Reguły zgód” lists', () => {
  it('lists the rules with what they allow, for whom and how often they were used; revokes one', async () => {
    wrap(<PermissionRulesPanel />);
    expect(await screen.findByText('npm test …')).toBeTruthy();
    expect(screen.getByText('linear/get_issue')).toBeTruthy();
    expect(screen.getByText('dla: Ala')).toBeTruthy();
    expect(screen.getByText('dla wszystkich osób')).toBeTruthy();
    expect(screen.getByText(/wszyscy agenci · w projekcie Sklep/)).toBeTruthy();
    expect(screen.getByText(/użyta 3×/)).toBeTruthy();
    expect(screen.getByText(/jeszcze nie użyta/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Usuń regułę npm test …' }));
    await waitFor(() => expect(del).toHaveBeenCalledWith('/api/agents/permission-rules/rule1'));
  });

  it('the agent card asks for this agent’s rules and shows an empty state', async () => {
    rules = [];
    wrap(<AgentPermissionRulesCard agentId="ag1" />);
    expect(await screen.findByText(/Brak reguł — agent pyta/)).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/api/agents/permission-rules', { query: { agentId: 'ag1' } });
  });

  it('tells about old servers in Settings and hides the agent card', () => {
    capability = false;
    const { unmount } = wrap(<PermissionRulesPanel />);
    expect(screen.getByText(/nie obsługuje jeszcze reguł/)).toBeTruthy();
    unmount();
    const { container } = wrap(<AgentPermissionRulesCard agentId="ag1" />);
    expect(container.textContent).toBe('');
  });
});
