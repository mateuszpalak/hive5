import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const get = vi.fn();
const post = vi.fn();
const push = vi.fn();
const session = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/shortcuts')),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
  useSession: () => session(),
  useWsEvent: vi.fn(),
  useMediaQuery: () => false,
  ModuleSlot: () => null,
}));
vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push } }), Link: () => null }));

import { AskAgentWidget } from './AskAgentWidget';
import { sentMessageResponseSchema } from '@hive/contracts';

const PROJECTS = [
  { id: 'p1', name: 'Płatności' },
  { id: 'p2', name: 'Projekt testowy' },
];
const AGENT = { id: 'a1', slug: 'bug-triager', name: 'Bug Triager', avatar: null, role: 'Triaż błędów', disabledAt: null, invocationPolicy: { mode: 'everyone' } };

function renderWidget() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AskAgentWidget settings={{}} onSave={vi.fn()} />
    </QueryClientProvider>,
  );
}

async function send(text: string) {
  const box = await screen.findByPlaceholderText('Poproś Bug Triager o…');
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Wyślij do Bug Triager' }));
  await waitFor(() => expect(post).toHaveBeenCalledWith('/api/chat/channels/c1/messages', expect.anything(), sentMessageResponseSchema));
  return (post.mock.calls.find((c) => c[0] === '/api/chat/channels/c1/messages')![1] as { body: string }).body;
}

beforeEach(() => {
  get.mockResolvedValue({ agents: [AGENT] });
  post.mockImplementation(async (path: string) => {
    if (path === '/api/chat/dms') return { channel: { id: 'c1' } };
    if (path.endsWith('/conversations')) return { conversation: { id: 'cv1' } };
    return { message: { id: 'm1' } };
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AskAgentWidget', () => {
  it('has no project picker of its own and sends the project from the app context', async () => {
    session.mockReturnValue({ org: { id: 'org-1' }, projects: PROJECTS, project: PROJECTS[1] });
    renderWidget();
    await screen.findByRole('button', { name: 'Agent: Bug Triager. Zmień agenta' });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText('Bez projektu')).toBeNull();
    expect(await send('Sprawdź zgłoszenie')).toBe('Sprawdź zgłoszenie\n\n_Projekt: Projekt testowy_');
  });

  it('sends without a project when the context is „Wszystkie projekty”', async () => {
    session.mockReturnValue({ org: { id: 'org-1' }, projects: PROJECTS, project: null });
    renderWidget();
    expect(await send('Sprawdź zgłoszenie')).toBe('Sprawdź zgłoszenie');
    expect(screen.queryByText(/w projekcie/)).toBeNull();
  });
});

describe('AskAgentWidget hint', () => {
  it('says what "/" does: no limit and no project', async () => {
    session.mockReturnValue({ org: { id: 'org-1' }, projects: PROJECTS, project: PROJECTS[1] });
    renderWidget();
    const box = await screen.findByPlaceholderText('Poproś Bug Triager o…');
    const hint = document.getElementById(box.getAttribute('aria-describedby')!)!;
    expect(hint.textContent).toBe('Naciśnij /, aby tu pisać');
    expect(screen.queryByText(/limicie|w projekcie|Projekt testowy/)).toBeNull();
  });

  it('is hidden while the field has focus or text', async () => {
    session.mockReturnValue({ org: { id: 'org-1' }, projects: PROJECTS, project: null });
    renderWidget();
    const box = await screen.findByPlaceholderText('Poproś Bug Triager o…');
    const hint = () => screen.queryByText(/aby tu pisać/);
    expect(hint()).not.toBeNull();
    fireEvent.focus(box);
    expect(hint()).toBeNull();
    expect(box.hasAttribute('aria-describedby')).toBe(false);
    fireEvent.change(box, { target: { value: 'draft' } });
    fireEvent.blur(box);
    expect(hint()).toBeNull();
    fireEvent.change(box, { target: { value: '' } });
    expect(hint()).not.toBeNull();
    expect(box.getAttribute('aria-describedby')).toBeTruthy();
  });
});

describe('AskAgentWidget "/" shortcut', () => {
  const press = (target: EventTarget, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key: '/', code: 'Slash', bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    return e;
  };

  beforeEach(() => session.mockReturnValue({ org: { id: 'org-1' }, projects: PROJECTS, project: null }));

  it('puts the cursor in the composer without typing the "/"', async () => {
    renderWidget();
    const box = (await screen.findByPlaceholderText('Poproś Bug Triager o…')) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'draft' } });
    box.blur();
    const e = press(document.body);
    expect(document.activeElement).toBe(box);
    expect(e.defaultPrevented).toBe(true);
    expect(box.value).toBe('draft');
    expect(box.selectionStart).toBe(5);
  });

  it('leaves "/" alone while typing in another field', async () => {
    renderWidget();
    await screen.findByPlaceholderText('Poproś Bug Triager o…');
    const other = document.createElement('input');
    document.body.append(other);
    other.focus();
    const e = press(other);
    expect(document.activeElement).toBe(other);
    expect(e.defaultPrevented).toBe(false);
    other.remove();
  });

  it('leaves "/" alone during IME composition, with ⌘ / Ctrl / ⌥, for "?" and while a menu or dialog is open', async () => {
    renderWidget();
    await screen.findByPlaceholderText('Poproś Bug Triager o…');
    for (const init of [{ isComposing: true }, { keyCode: 229 }, { metaKey: true }, { ctrlKey: true }, { altKey: true }, { key: '?', shiftKey: true }]) {
      const e = press(document.body, init);
      expect(e.defaultPrevented, JSON.stringify(init)).toBe(false);
      expect(document.activeElement).toBe(document.body);
    }
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    document.body.append(menu);
    expect(press(document.body).defaultPrevented).toBe(false);
    menu.remove();
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);
    expect(press(document.body).defaultPrevented).toBe(false);
    dialog.remove();
    expect(document.activeElement).toBe(document.body);
  });
});

describe('Home composer (PLQ-697)', () => {
  const sentBody = () => post.mock.calls.find((c) => c[0] === '/api/chat/channels/c1/messages')![1] as { planFirst?: boolean };

  it('sends "Plan first" only when picked and shows no payer label', async () => {
    session.mockReturnValue({ org: { id: 'o1' }, project: null, projects: PROJECTS });
    renderWidget();
    expect(screen.queryByText('z Twojego limitu')).toBeNull();
    await screen.findByPlaceholderText('Poproś Bug Triager o…');
    const plan = screen.getByRole('button', { name: 'Najpierw plan' });
    expect(plan.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(plan);
    expect(plan.getAttribute('aria-pressed')).toBe('true');
    await send('zaplanuj refaktor');
    expect(sentBody().planFirst).toBe(true);
    await waitFor(() => expect(plan.getAttribute('aria-pressed')).toBe('false'));
  });

  it('does not send planFirst by default', async () => {
    session.mockReturnValue({ org: { id: 'o1' }, project: null, projects: PROJECTS });
    renderWidget();
    await send('napraw błąd');
    expect(sentBody().planFirst).toBeUndefined();
  });

  it('always stays on Home after sending and offers no "Stay on Home" switch (D115)', async () => {
    session.mockReturnValue({ org: { id: 'o1' }, project: null, projects: PROJECTS });
    renderWidget();
    await send('sprawdź logi');
    expect(screen.queryByRole('switch')).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });

  it('shows "Plan first" as always on for an agent that always plans', async () => {
    get.mockResolvedValue({ agents: [{ ...AGENT, planFirst: true }] });
    session.mockReturnValue({ org: { id: 'o1' }, project: null, projects: PROJECTS });
    renderWidget();
    const plan = await screen.findByRole('button', { name: 'Najpierw plan' });
    await waitFor(() => expect(plan.getAttribute('aria-pressed')).toBe('true'));
    expect((plan as HTMLButtonElement).disabled).toBe(true);
    await send('zrób to');
    expect(sentBody().planFirst).toBeUndefined();
  });
});
