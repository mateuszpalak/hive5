import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { evidenceSummary, type EvidenceBrowserCheck, type EvidenceCommandCheck, type EvidenceCriterion, type EvidenceEntry, type EvidencePack, type WorkflowNode } from '@hive/contracts';
import type { Approval, RunDetail, RunStep } from '../types';

const get = vi.fn();
const post = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/shell')),
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args) },
  useWsEvent: () => {},
  useSession: () => ({ user: { id: 'me' }, org: { id: 'org' }, hasRole: () => false }),
  slotEntries: () => [{}],
  ModuleSlot: ({ name, props }: { name: string; props: object }) => <div data-testid={name}>{JSON.stringify(props)}</div>,
}));

const { StepActions } = await import('../run/StepActions');

afterEach(() => {
  cleanup();
  get.mockReset();
  post.mockReset();
});

const entry = (over: Partial<EvidenceEntry>): EvidenceEntry => ({
  id: crypto.randomUUID(),
  source: 'agent',
  status: 'proven',
  note: null,
  proofs: [],
  authorName: 'Tester',
  agentRunId: null,
  version: 2,
  outdated: false,
  createdAt: '2026-12-28T10:00:00.000Z',
  ...over,
});
const criterion = (id: string, over: Partial<EvidenceCriterion>): EvidenceCriterion => ({
  key: `${id}:x`,
  id,
  text: `text of ${id}`,
  status: 'not_checked',
  source: null,
  outdated: false,
  ciCheck: null,
  entries: [],
  browserChecks: [],
  commandCheck: null,
  ...over,
});

const criteria = [
  criterion('AC-1', {
    status: 'claimed',
    source: 'agent',
    entries: [
      entry({
        note: '<img src=x onerror=alert(1)>',
        proofs: [
          { kind: 'command', command: 'npm test', exitCode: 0, output: 'ok' },
          { kind: 'link', url: 'https://ci.example/1', label: 'Log' },
          { kind: 'file', fileId: 'f1', name: 'shot.png', mimeType: 'image/png', size: 10, url: '/api/workflows/runs/r1/evidence/files/f1' },
        ],
      }),
    ],
  }),
  criterion('AC-2', { outdated: true, entries: [entry({ version: 1, outdated: true })] }),
  criterion('AC-3', { status: 'proven', source: 'person' }),
];

const pack = (over: Partial<EvidencePack> = {}): EvidencePack => ({
  runId: 'r1',
  document: { name: 'prd', state: 'approved', approvedAt: '2026-12-28T09:00:00.000Z', changedAfterApproval: false },
  version: { id: '00000000-0000-4000-8000-000000000002', number: 2, agentRunId: 'run-2', commitSha: 'c2', createdAt: '2026-12-28T09:30:00.000Z' },
  criteria,
  duplicateIds: [],
  removed: [],
  unmatched: [],
  risks: [{ text: 'slow networks', from: 'QA' }],
  summary: evidenceSummary(criteria),
  ci: { state: 'not_used', error: null },
  device: null,
  canAdd: true,
  ...over,
});

const openEntries = () => screen.getAllByRole('button', { name: /wpis/ }).forEach((b) => fireEvent.click(b));

function show(value: EvidencePack | null, config: WorkflowNode['config'] = { evidence: { criteria: 'prd' } }) {
  get.mockResolvedValue({ pack: value });
  const node: WorkflowNode = { id: 'gate', kind: 'approval', label: 'Release', position: { x: 0, y: 0 }, config };
  const step = { id: 's1', nodeId: 'gate', nodeKind: 'approval', status: 'blocked', attempt: 1, output: null, input: {}, meta: {} } as unknown as RunStep;
  const approval = { id: 'a1', stepId: 's1', nodeId: 'gate', title: 'Release', criteria: 'ok', approverIds: ['me'], requiredArtifacts: [], status: 'pending', decisions: [] } as unknown as Approval;
  const detail = {
    run: { id: 'r1', status: 'blocked', steps: [step], context: {} },
    graph: { nodes: [node], edges: [] },
    approvals: [approval],
    artifacts: [],
    gateAccess: {},
  } as unknown as RunDetail;
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;
  return render(<StepActions detail={detail} node={node} step={step} current catalog={undefined} />, { wrapper });
}

const browserCheck = (over: Partial<EvidenceBrowserCheck>): EvidenceBrowserCheck => ({
  id: crypto.randomUUID(),
  phase: 'after',
  viewport: 'desktop',
  reason: null,
  recording: null,
  detail: null,
  browser: 'Test 1.0',
  commitSha: 'a'.repeat(40),
  uncommitted: false,
  page: { address: '/cart', title: 'Cart', consoleErrors: ['boom'], failedRequests: [{ method: 'GET', url: 'https://x.example/', status: null, error: null, blocked: true }], stepError: null },
  screenshots: [{ fileId: 's1', name: 'Cart', address: '/cart', width: 1280, height: 800, url: '/api/workflows/runs/r1/evidence/files/s1' }],
  authorName: 'QA',
  agentRunId: 'run-2',
  outdated: false,
  createdAt: '2026-12-28T10:00:00.000Z',
  ...over,
});

describe('browser checks of a criterion (PLQ-912, D189)', () => {
  const showChecks = (browserChecks: EvidenceBrowserCheck[]) => show(pack({ criteria: [criterion('AC-1', { browserChecks })] }));

  it('shows before and after per screen size with errors, and says an agent attached them', async () => {
    showChecks([browserCheck({ phase: 'before' }), browserCheck({ createdAt: '2026-12-28T09:00:00.000Z', outdated: true }), browserCheck({}), browserCheck({ viewport: 'phone' })]);
    const desktop = within(await screen.findByRole('region', { name: 'Szerokość komputera' }));
    expect(desktop.getAllByRole('img').map((i) => i.getAttribute('alt'))).toEqual(['Przed zmianą, Szerokość komputera: Cart', 'Po zmianie, Szerokość komputera: Cart']);
    expect(desktop.getAllByText('1 błąd w konsoli')).toHaveLength(2);
    expect(desktop.getAllByText(/Dołączone przez agenta QA/)).toHaveLength(2);
    fireEvent.click(desktop.getAllByRole('button', { name: '1 nieudane żądanie' })[0]!);
    expect(desktop.getByText('GET https://x.example/: zablokowane przez zasady sieci')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Szerokość telefonu' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '1 wcześniejsze sprawdzenie' })).toBeTruthy();
  });

  it('plays a recording and says when its end is missing', async () => {
    const recording = { fileId: 'f1', width: 1280, height: 800, durationMs: 65_400, cut: true, url: '/api/workflows/runs/r1/evidence/files/f1' };
    showChecks([browserCheck({ recording })]);
    const figure = await screen.findByTestId('browser-recording');
    expect(figure.textContent).toBe('Nagranie kroków, 1:05, bez dźwięku. Brakuje końca: nagranie osiągnęło największy rozmiar.');
    expect(within(figure).getByLabelText('Po zmianie, Szerokość komputera: Nagranie kroków, 1:05, bez dźwięku.').hasAttribute('controls')).toBe(true);
  });

  it('gives the reason when the device could not open a browser', async () => {
    showChecks([browserCheck({ reason: 'no_browser', detail: 'none installed', page: null, screenshots: [] })]);
    expect(await screen.findByText(/Niesprawdzone\. Na urządzeniu nie ma Chrome/)).toBeTruthy();
    expect(screen.getByText('none installed')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
  });
});

describe('the evidence pack on a gate', () => {
  it('comes first, then the changes, the risks and the decision', async () => {
    show(pack());
    const view = await screen.findByTestId('evidence-pack');
    const text = view.textContent;
    expect(text.indexOf('Dowody dla kryteriów')).toBeLessThan(text.indexOf('Zmiany w tym wyniku'));
    expect(text.indexOf('Zmiany w tym wyniku')).toBeLessThan(text.indexOf('Ryzyka'));
    expect(screen.getByTestId('workflow.run.changes').textContent).toBe('{"agentRunId":"run-2"}');
    const gate = screen.getByTestId('gate-decision');
    expect(gate.firstElementChild).toBe(view);
  });

  it('shows every criterion, and the word of an agent never as proven', async () => {
    show(pack());
    const rows = await screen.findAllByTestId('evidence-criterion');
    openEntries();
    expect(rows.map((r) => r.dataset['status'])).toEqual(['claimed', 'not_checked', 'proven']);
    expect(rows[0]!.textContent).toContain('Twierdzenie agenta, niezweryfikowane');
    expect(rows[0]!.textContent).not.toContain('Udowodnione');
    expect(rows[1]!.textContent).toContain('Niesprawdzone');
    expect(rows[1]!.textContent).toContain('Nieaktualne: z wersji v1');
    expect(screen.getByTestId('evidence-summary').textContent).toBe('3 kryteria · 1 niesprawdzone · 1 tylko na słowo agenta · 1 z dowodem');
  });

  it('renders the text of an agent as text and images from Hive5 only', async () => {
    const { container } = show(pack());
    await screen.findByTestId('evidence-pack');
    openEntries();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    expect([...container.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual(['/api/workflows/runs/r1/evidence/files/f1']);
    expect(screen.getByText('Log (ci.example)').getAttribute('href')).toBe('https://ci.example/1');
  });

  it('says what is missing instead of hiding it', async () => {
    show(
      pack({
        criteria: [],
        version: null,
        risks: [],
        document: { name: 'prd', state: 'approved', approvedAt: '2026-12-28T09:00:00.000Z', changedAfterApproval: true },
        removed: [{ id: 'AC-9', text: 'gone' }],
        unmatched: [{ ...entry({}), criterionId: 'AC-7', criterionText: null }],
        ci: { state: 'not_connected', error: null },
      }),
    );
    const text = (await screen.findByTestId('evidence-pack')).textContent;
    for (const part of ['nie znaleziono kryteriów', 'zmienił się po zatwierdzeniu', 'nie ma zapisanej wersji', 'AC-9', 'AC-7', 'Nie zgłoszono żadnych ryzyk', 'GitHub nie jest połączony'])
      expect(text).toContain(part);
  });

  it('adds the proof of a person to the version they looked at', async () => {
    show(pack());
    post.mockResolvedValue({ pack: pack() });
    fireEvent.click(await screen.findByRole('button', { name: 'Dodaj dowód dla AC-2' }));
    const dialog = within(screen.getByRole('dialog'));
    const save = dialog.getByRole('button', { name: 'Zapisz' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText('Co zostało sprawdzone i co było widać'), { target: { value: 'Sprawdzone' } });
    fireEvent.change(dialog.getByLabelText('Link (http lub https)'), { target: { value: 'javascript:1' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText('Link (http lub https)'), { target: { value: '' } });
    fireEvent.click(save);
    await waitFor(() => expect(post).toHaveBeenCalled());
    const form = post.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(form)).toEqual({ criterionKey: 'AC-2:x', versionId: pack().version!.id, status: 'proven', note: 'Sprawdzone' });
  });

  it('is not loaded for a gate without the setting', () => {
    show(pack(), {});
    expect(get).not.toHaveBeenCalled();
    expect(screen.getByTestId('gate-decision')).toBeTruthy();
  });
});

const commandCheck = (over: Partial<EvidenceCommandCheck>): EvidenceCommandCheck => ({
  name: 'tests',
  command: 'npm test',
  state: 'finished',
  reason: null,
  detail: null,
  exitCode: 0,
  output: '12 passed',
  commitSha: 'abcdef1234567',
  version: 2,
  attempt: 1,
  outdated: false,
  startedByName: 'Ola',
  finishedAt: '2026-12-28T10:00:00.000Z',
  ...over,
});
const device = { blocker: null, ownerName: 'Ola', canRun: true, running: false };

describe('commands run by the device (PLQ-1003, D239)', () => {
  it('shows the result with its version and never calls it proven', async () => {
    const passed = [criterion('AC-1', { status: 'passed', source: 'device', commandCheck: commandCheck({ attempt: 2 }) })];
    show(pack({ criteria: passed, summary: evidenceSummary(passed), device }));
    const row = await screen.findByTestId('evidence-criterion');
    expect(within(row).getByText('Przeszło na urządzeniu')).toBeTruthy();
    for (const part of ['kod wyjścia 0', 'npm test', 'wersja v2, commit abcdef1', 'uruchamia: Ola', 'próba 2', '12 passed']) expect(row.textContent).toContain(part);
    expect(row.textContent).not.toContain('według agenta');
    expect(screen.getByTestId('evidence-summary').textContent).toBe('1 kryterium · 1 przeszło na urządzeniu · 0 z dowodem');
  });

  it('the owner of the device starts the commands for the version they look at', async () => {
    const waiting = [criterion('AC-1', { commandCheck: commandCheck({ state: 'not_run', exitCode: null, output: null, version: null, attempt: 0 }) })];
    show(pack({ criteria: waiting, device }));
    post.mockResolvedValue({ pack: pack({ criteria: waiting, device: { ...device, canRun: false, running: true } }) });
    fireEvent.click(await screen.findByRole('button', { name: 'Uruchom polecenia na moim urządzeniu' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/workflows/runs/r1/evidence/commands', { versionId: pack().version!.id }, expect.anything()));
    expect(await screen.findByText(/uruchamia polecenia na czystej kopii/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Uruchom polecenia na moim urządzeniu' })).toBeNull();
  });

  it('says why nothing was checked, and who can start the commands', async () => {
    const failed = [criterion('AC-1', { commandCheck: commandCheck({ reason: 'setup_failed', exitCode: null, outdated: true }) })];
    show(pack({ criteria: failed, device: { ...device, canRun: false } }));
    expect((await screen.findByTestId('evidence-command')).textContent).toMatch(/niesprawdzone, polecenie przygotowania.*Nieaktualne/);
    expect(screen.getByTestId('evidence-device').textContent).toContain('właścicielem jest Ola');
    cleanup();
    show(pack({ criteria: failed, device: { ...device, canRun: false, blocker: 'needs_consent' } }));
    expect((await screen.findByTestId('evidence-device')).textContent).toContain('nie dopuszcza jeszcze');
  });
});
