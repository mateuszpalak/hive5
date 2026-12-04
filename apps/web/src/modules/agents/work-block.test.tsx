import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { activityTool, summarizeActivity, type AgentActivityRow, type AgentRunWorkSummary } from '@hive/contracts';

/** Idea W1: "N steps · tools · time" under an agent's reply in chat. */

const get = vi.fn();
let continueCapability: boolean | null = null;
const handlers = new Map<string, (p: unknown) => void>();
const topics: (string | null | undefined)[] = [];
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/server.messages')),
  api: { get: (...args: unknown[]) => get(...args) },
  useSession: () => ({ user: { id: 'u1' }, org: { id: 'o1' }, hasRole: () => false }),
  useWsEvent: (name: string, fn: (p: unknown) => void) => void handlers.set(name, fn),
  useWsTopic: (topic: string | null | undefined) => void topics.push(topic),
  // PLQ-613: "Add instruction" (continue-run.test.tsx) stays off here unless a test turns it on
  useServerCapability: () => continueCapability,
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, params, ...rest }: { children: ReactNode; to: string; params: { runId: string } }) => (
    <a href={to.replace('$runId', params.runId)} {...rest}>
      {children}
    </a>
  ),
}));

const { AgentWorkBlock } = await import('./WorkBlock');

let n = 0;
const row = (extra: Partial<AgentActivityRow>): AgentActivityRow => ({
  id: `r${n++}`,
  runId: 'run1',
  verb: 'read',
  object: 'src/a.ts',
  outcome: null,
  status: 'ok',
  collapsedKind: null,
  rawRef: { fromSeq: 0, toSeq: 1 },
  startedAt: '2026-11-26T10:00:00Z',
  finishedAt: '2026-11-26T10:00:01Z',
  ...extra,
});

const RUN = { startedAt: '2026-11-26T10:00:00Z', finishedAt: '2026-11-26T10:00:12Z' };
const summary = (runId: string, rows: AgentActivityRow[], status: AgentRunWorkSummary['status'] = 'succeeded', finishedAt: string | null = RUN.finishedAt) =>
  summarizeActivity(rows, { id: runId, status, startedAt: RUN.startedAt, finishedAt });

const doneRows = [
  row({ id: 'a', verb: 'read', object: 'src/pay.ts', collapsedKind: 'read', rawRef: { fromSeq: 0, toSeq: 1, toolUseId: 'tu-a' } }),
  row({ id: 'b', verb: 'edited', object: 'src/pay.ts', outcome: '+12 −3', detail: { added: 12, removed: 3 }, rawRef: { fromSeq: 2, toSeq: 3, toolUseId: 'tu-b' } }),
  row({ id: 'c', verb: 'tested', object: 'npm test', outcome: 'wszystkie przeszły (40)', rawRef: { fromSeq: 4, toSeq: 5, toolUseId: 'tu-c' }, finishedAt: '2026-11-26T10:00:09Z' }),
  row({ id: 'd', verb: 'replied', object: null, outcome: 'Gotowe' }),
];

let summaries: Record<string, AgentRunWorkSummary> = {};
let activity: Record<string, AgentActivityRow[]> = {};

function routeApi() {
  get.mockImplementation(async (url: string, opts?: { query?: { ids?: string } }) => {
    if (url === '/api/agents/runs/summaries') return { summaries: opts!.query!.ids!.split(',').flatMap((id) => (summaries[id] ? [summaries[id]] : [])) };
    const m = /^\/api\/agents\/runs\/([^/]+)\/activity$/.exec(url);
    if (m) return { rows: activity[m[1]!] ?? [] };
    const r = /^\/api\/agents\/runs\/([^/]+)$/.exec(url);
    if (r)
      return {
        run: {},
        agent: null,
        approvals: [],
        live: false,
        events: [
          { seq: 0, type: 'tool_use', data: { type: 'tool_use', id: 'tu-c', name: 'Bash', input: { command: 'npm test' } }, createdAt: RUN.startedAt },
          { seq: 1, type: 'tool_result', data: { type: 'tool_result', id: 'tu-c', output: `PASS ${'x'.repeat(900)}`, isError: false }, createdAt: RUN.startedAt },
        ],
      };
    throw new Error(`unexpected ${url}`);
  });
}

function wrap(children: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

const props = (runId: string | null, streaming = false) => ({ messageId: `m-${runId}`, channelId: 'c1', agentId: 'ag1', runId, streaming });

beforeEach(() => {
  summaries = {};
  activity = {};
  handlers.clear();
  topics.length = 0;
  routeApi();
});
afterEach(() => {
  cleanup();
  get.mockReset();
});

describe('work summary (contracts)', () => {
  it('counts steps without the reply and dedupes tool families in order of use', () => {
    const s = summary('run1', doneRows);
    expect(s).toMatchObject({ steps: 3, errors: 0, current: null, single: null });
    expect(s.tools).toEqual([
      { key: 'files', label: 'Files', count: 2 },
      { key: 'tests', label: 'Tests', count: 1 },
    ]);
    expect(activityTool({ verb: 'called', object: 'github: create_issue' })).toEqual({ key: 'tool:github', label: 'github' });
    expect(activityTool({ verb: 'searched', object: 'knowledge: refunds' })).toEqual({ key: 'knowledge', label: 'Knowledge' });
    expect(activityTool({ verb: 'thought', object: null })).toBeNull();
    // a pending approval is the current step even when a tool is still running
    const live = summarizeActivity([row({ verb: 'ran', status: 'running' }), row({ verb: 'asked', object: 'uruchomienie', status: 'blocked' })], {
      id: 'r',
      status: 'blocked',
      startedAt: RUN.startedAt,
      finishedAt: null,
    });
    expect(live.current?.verb).toBe('asked');
  });
});

describe('AgentWorkBlock', () => {
  it('batches the summaries of the replies on screen and shows steps · tools · time', async () => {
    summaries = { run1: summary('run1', doneRows), run2: summary('run2', [row({ runId: 'run2', verb: 'ran', object: 'ls' }), row({ runId: 'run2', verb: 'fetched', object: 'https://x.test' })]) };
    render(
      wrap(
        <>
          <AgentWorkBlock {...props('run1')} />
          <AgentWorkBlock {...props('run2')} />
        </>,
      ),
    );
    const line = await screen.findByRole('button', { name: /3 kroki/ });
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]![1]).toEqual({ query: { ids: 'run1,run2' } });
    // PLQ-490: tool families in the active language (the server sends English labels)
    expect(line.textContent).toContain('Pliki');
    expect(line.textContent).toContain('Testy');
    expect(line.textContent).toContain('12 s');
    expect(line.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('button', { name: /2 kroki/ }).textContent).toContain('Internet');
  });

  it('opens the steps (lazily), their times, tool input / output and the full run link', async () => {
    summaries = { run1: summary('run1', doneRows) };
    activity = { run1: doneRows };
    render(wrap(<AgentWorkBlock {...props('run1')} />));
    const line = await screen.findByRole('button', { name: /3 kroki/ });
    expect(get.mock.calls.some(([url]) => String(url).endsWith('/activity'))).toBe(false);
    fireEvent.click(line);
    expect(line.getAttribute('aria-expanded')).toBe('true');
    const list = await screen.findByRole('list', { name: 'Kroki agenta' });
    expect(line.getAttribute('aria-controls')).toBe(list.parentElement!.id);
    expect(list.textContent).toContain('Edytował');
    expect(list.textContent).toContain('+12');
    expect(list.textContent).not.toContain('Odpowiedział');
    expect(list.textContent).toContain('9 s');
    expect(screen.getByRole('link', { name: /Pełny przebieg/ }).getAttribute('href')).toBe('/agents/runs/run1');

    fireEvent.click(screen.getByRole('button', { name: /Uruchomił testy/ }));
    expect(await screen.findByText('Wejście')).toBeTruthy();
    expect(screen.getByText(/"command": "npm test"/)).toBeTruthy();
    const more = screen.getByRole('button', { name: /Pokaż całość \(905 znaków\)/ });
    fireEvent.click(more);
    expect(screen.getByRole('button', { name: 'Zwiń' })).toBeTruthy();
  });

  it('a single step is named instead of „1 krok”; a plain answer and a private run show nothing', async () => {
    summaries = {
      one: summary('one', [row({ runId: 'one', verb: 'edited', object: 'README.md', outcome: '+2 −0', detail: { added: 2, removed: 0 } })]),
      plain: summary('plain', [row({ runId: 'plain', verb: 'replied', object: null })]),
    };
    const { container } = render(
      wrap(
        <>
          <AgentWorkBlock {...props('one')} />
          <AgentWorkBlock {...props('plain')} />
          <AgentWorkBlock {...props('private')} />
          <AgentWorkBlock {...props(null)} />
        </>,
      ),
    );
    const line = await screen.findByRole('button', { name: /Edytował README\.md/ });
    expect(line.textContent).toContain('+2 −0');
    expect(line.textContent).not.toMatch(/1 krok/);
    expect(container.querySelectorAll('[data-testid="agent-work-block"]')).toHaveLength(1);
  });

  it('streams live: the current step, new rows and the finished state', async () => {
    const running = row({ id: 'e', verb: 'edited', object: 'src/pay.ts', status: 'running', finishedAt: null, rawRef: { fromSeq: 2, toSeq: null, toolUseId: 'tu-e' } });
    const first = row({ id: 'a', verb: 'read', object: 'src/pay.ts' });
    summaries = { live: summary('live', [first, running], 'running', null) };
    activity = { live: [first, running] };
    render(wrap(<AgentWorkBlock {...props('live', true)} />));
    const line = await screen.findByRole('button', { name: /Edytuje src\/pay\.ts/ });
    expect(line.textContent).toContain('2 kroki');
    expect(topics).toContain('agent.run:live');
    act(() => handlers.get('agent.activity.row')!({ runId: 'live', agentId: 'ag1', row: { ...running, status: 'ok', finishedAt: '2026-11-26T10:00:05Z' } }));
    act(() => handlers.get('agent.activity.row')!({ runId: 'live', agentId: 'ag1', row: row({ id: 'f', verb: 'tested', object: 'npm test', status: 'running', finishedAt: null }) }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Uruchamia testy npm test/ }).textContent).toContain('3 kroki'));
    // rows of other runs are ignored
    act(() => handlers.get('agent.activity.row')!({ runId: 'other', agentId: 'ag1', row: row({ id: 'g', verb: 'ran' }) }));
    expect(screen.getByRole('button', { name: /3 kroki/ })).toBeTruthy();
    act(() => handlers.get('agent.run.event')!({ runId: 'live', agentId: 'ag1', event: { type: 'status', status: 'blocked' } }));
    expect(await screen.findByRole('button', { name: /Czeka na decyzję/ })).toBeTruthy();
  });
  it('PLQ-607: a run the viewer is not a participant of: "worked 12 s", no steps, no stream, nothing to open', async () => {
    summaries = { priv: { ...summary('priv', []), private: true } };
    render(wrap(<AgentWorkBlock {...props('priv')} />));
    const line = await screen.findByTestId('agent-work-private');
    expect(line.textContent).toContain('Pracował 12 s');
    expect(line.textContent).toContain('prywatne');
    expect(screen.queryByRole('button')).toBeNull();
    expect(topics.filter(Boolean)).toEqual([]);
    expect(get.mock.calls.some(([url]) => String(url).endsWith('/activity'))).toBe(false);
  });
  it('PLQ-613: the private view offers no "Add instruction" and never asks how a continuation would go', async () => {
    continueCapability = true;
    try {
      summaries = { priv2: { ...summary('priv2', []), private: true } };
      render(wrap(<AgentWorkBlock {...props('priv2')} />));
      await screen.findByTestId('agent-work-private');
      expect(screen.queryByText('Dodaj polecenie')).toBeNull();
      expect(get.mock.calls.some(([url]) => String(url).endsWith('/continue'))).toBe(false);
    } finally {
      continueCapability = null;
    }
  });
});
