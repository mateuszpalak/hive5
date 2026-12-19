import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render as rtlRender, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import type { Attachment } from '@hive/contracts';

const discard = vi.fn(async (_id: string) => {});
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/composer-tokens')),
  ...(await vi.importActual<object>('@/lib/composer-options')),
  ws: { sendTyping: vi.fn() },
  useSession: () => ({ org: { id: 'org-1' } }),
  api: { get: vi.fn(async () => ({ maxBytes: 1000, perMessage: 2 })), post: vi.fn(), delete: vi.fn(async () => undefined) },
  apiUrl: (p: string) => p,
  platform: { isNative: false, token: () => null },
  ApiError: class extends Error {},
}));
const sharedFiles = vi.fn(async (_q: string) => ({
  hasMore: false,
  attachments: [
    {
      attachment: { id: 'f1', name: 'plan.md', mimeType: 'text/markdown', size: 12, url: '/api/chat/attachments/f1/plan.md' },
      kind: 'document',
      messageId: 'm-old',
      threadId: null,
      channel: { id: 'c-other', name: 'design', kind: 'public' },
      author: { kind: 'user', id: 'u1' },
      postedAt: '2026-12-01T10:00:00Z',
    },
  ],
}));
vi.mock('../api', () => ({
  chatKeys: { attachmentConfig: () => ['chat', 'attachments', 'config'], sharedFiles: (org: string, q: string) => ['chat', 'attachments', 'shared', org, q] },
  chatApi: { attachmentConfig: async () => ({ maxBytes: 1000, perMessage: 2 }), discardAttachment: (id: string) => discard(id), sharedFiles: (q: string) => sharedFiles(q) },
}));
const uploads: { file: File; resolve: (a: Attachment) => void; reject: (e: Error) => void; onProgress?: (f: number) => void }[] = [];
vi.mock('../attachments/upload', () => ({
  uploadAttachment: (file: File, opts: { onProgress?: (f: number) => void }) =>
    new Promise<Attachment>((resolve, reject) => uploads.push({ file, resolve, reject, ...(opts.onProgress ? { onProgress: opts.onProgress } : {}) })),
}));
const toastError = vi.fn();
const toastInfo = vi.fn();
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: { error: (...a: unknown[]) => toastError(...a), success: vi.fn(), info: (...a: unknown[]) => toastInfo(...a) } }));

function render(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}
const att = (id: string, name: string): Attachment => ({ id, name, mimeType: 'text/plain', size: 3, url: `/api/chat/attachments/${id}/${name}` });
vi.mock('../hooks', () => ({
  useMentionCandidates: () => [
    { kind: 'agent', id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Code Reviewer', hint: 'reviewer', avatar: null },
    { kind: 'user', id: '11111111-1111-4111-8111-111111111111', name: 'Ala Kowalska', hint: 'ala@example.com', avatar: null },
  ],
}));

import { Composer } from './Composer';
import { composerTokens } from '@/lib/composer-tokens';

afterEach(cleanup);

describe('Composer', () => {
  it('autocompletes a mention and sends markup on Enter', async () => {
    const onSubmit = vi.fn();
    render(<Composer channelId="c1" onSubmit={onSubmit} />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'hej @rev', selectionStart: 8 } });
    expect(screen.getByRole('listbox', { name: 'Wspomnij osobę lub agenta' })).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(box.value).toBe('hej @Code Reviewer ');
    fireEvent.change(box, { target: { value: 'hej @Code Reviewer zobacz', selectionStart: 25 } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith('hej @[Code Reviewer](agent:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa) zobacz', []));
    await vi.waitFor(() => expect(box.value).toBe(''));
  });

  it('has no mention button: typing „@” is the way to mention', () => {
    render(<Composer channelId="c-at" onSubmit={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Wspomnij/ })).toBeNull();
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: '@', selectionStart: 1 } });
    expect(screen.getAllByRole('option')).toHaveLength(2);
  });

  it('keeps newlines with Shift+Enter and ignores empty messages', () => {
    const onSubmit = vi.fn();
    render(<Composer channelId="c2" onSubmit={onSubmit} />);
    const box = screen.getByRole('textbox');
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.change(box, { target: { value: 'a', selectionStart: 1 } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe('Composer tokens (PLQ-431)', () => {
  it('shows tokens another module put in, sends their text with the message and tells them the message id', async () => {
    const onSent = vi.fn();
    const onRemove = vi.fn();
    const onSubmit = vi.fn(async () => ({ messageId: 'm-1' }));
    render(<Composer channelId="c-tok" conversationId="tab-1" onSubmit={onSubmit} />);
    act(() =>
      composerTokens.add({ channelId: 'c-tok', conversationId: 'tab-1' }, [
        { id: 't1', label: 'pay.ts:2–3', title: 'b = 2', text: '`src/pay.ts:2–3`\nb = 2', onSent },
        { id: 't2', label: 'new.ts:1', text: 'drugi', onRemove },
      ]),
    );
    const chips = screen.getByRole('list', { name: 'Dołączone do wiadomości' });
    expect(chips.textContent).toContain('pay.ts:2–3');
    fireEvent.click(screen.getByRole('button', { name: 'Usuń z wiadomości: new.ts:1' }));
    expect(onRemove).toHaveBeenCalled();
    expect(chips.textContent).not.toContain('new.ts:1');
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: 'Popraw to', selectionStart: 9 } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith('Popraw to\n\n`src/pay.ts:2–3`\nb = 2', []));
    await vi.waitFor(() => expect(onSent).toHaveBeenCalledWith('m-1'));
    expect(screen.queryByRole('list', { name: 'Dołączone do wiadomości' })).toBeNull();
    expect(composerTokens.get({ channelId: 'c-tok', conversationId: 'tab-1' })).toEqual([]);
  });

  it('keeps the tokens when sending failed', async () => {
    const onSubmit = vi.fn(async () => false);
    render(<Composer channelId="c-tok2" onSubmit={onSubmit} />);
    act(() => composerTokens.add({ channelId: 'c-tok2' }, [{ id: 't1', label: 'a.ts:1', text: 'x' }]));
    fireEvent.click(screen.getByRole('button', { name: 'Wyślij' }));
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith('x', []));
    expect(screen.getByRole('list', { name: 'Dołączone do wiadomości' })).toBeTruthy();
    act(() => composerTokens.clear({ channelId: 'c-tok2' }));
  });
});

describe('Composer attachments', () => {
  it('uploads picked files, waits for them and sends them with an empty body', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    const onSubmit = vi.fn();
    render(<Composer channelId="c3" onSubmit={onSubmit} />);
    const input = screen.getByTestId('composer-file-input') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['abc'], 'a.txt', { type: 'text/plain' })] } });
    await vi.waitFor(() => expect(uploads.length).toBe(1));
    act(() => uploads[0]!.onProgress?.(0.5));
    expect(screen.getByText('Wysyłanie… 50%')).toBeTruthy();
    const send = screen.getByRole('button', { name: 'Wyślij' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await act(async () => uploads[0]!.resolve(att('a1', 'a.txt')));
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    fireEvent.click(send);
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith('', [att('a1', 'a.txt')]));
    await vi.waitFor(() => expect(screen.queryByText('a.txt')).toBeNull());
    expect(discard).not.toHaveBeenCalled();
  });

  it('pastes screenshots, rejects too big / too many files, removes uploads', async () => {
    uploads.length = 0;
    const onSubmit = vi.fn();
    render(<Composer channelId="c4" onSubmit={onSubmit} />);
    const box = screen.getByRole('textbox');
    const shot = new File([new Uint8Array(10)], 'image.png', { type: 'image/png' });
    fireEvent.paste(box, { clipboardData: { files: [shot], items: [], types: ['Files'], getData: () => '' } });
    await vi.waitFor(() => expect(uploads.length).toBe(1));
    expect(uploads[0]!.file.name).toMatch(/^Wklejony obraz .+\.png$/);
    await act(async () => uploads[0]!.resolve(att('p1', uploads[0]!.file.name)));
    const input = screen.getByTestId('composer-file-input') as HTMLInputElement;
    await vi.waitFor(() => expect(screen.getByText(/Wysyłanie|B$/)).toBeTruthy());
    fireEvent.change(input, { target: { files: [new File([new Uint8Array(2000)], 'duzy.bin'), new File(['x'], 'b.txt'), new File(['y'], 'c.txt')] } });
    await vi.waitFor(() => expect(toastError).toHaveBeenCalledTimes(2));
    expect(uploads.length).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: `Usuń ${uploads[0]!.file.name}` }));
    expect(discard).toHaveBeenCalledWith('p1');
  });

  it('accepts files dropped on the composer', async () => {
    uploads.length = 0;
    render(<Composer channelId="c5" onSubmit={vi.fn()} />);
    const box = screen.getByRole('textbox');
    const file = new File(['z'], 'z.txt', { type: 'text/plain' });
    fireEvent.dragOver(box, { dataTransfer: { types: ['Files'], files: [file], items: [] } });
    expect(screen.getByText('Upuść pliki, aby je załączyć')).toBeTruthy();
    fireEvent.drop(box, { dataTransfer: { types: ['Files'], files: [file], items: [] } });
    await vi.waitFor(() => expect(uploads.map((u) => u.file.name)).toEqual(['z.txt']));
  });
});

describe('Composer „/” commands and stop (U1, U2)', () => {
  const commands = (run = vi.fn()) => [
    { name: 'zadanie', title: 'Utwórz zadanie', description: 'z tekstu', group: 'actions' as const, run },
    { name: 'zleć', aliases: ['zlec'], title: 'Zleć wykonanie…', description: 'handoff', group: 'actions' as const, run: vi.fn() },
    {
      name: 'raport',
      title: 'Code Reviewer',
      description: 'skill',
      group: 'skills' as const,
      insert: { text: '@Code Reviewer użyj skilla „raport”: ', mention: { kind: 'agent' as const, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Code Reviewer' } },
    },
  ];

  it('opens the menu on „/”, filters fuzzily and runs the picked command with the text after it', async () => {
    const run = vi.fn();
    const onSubmit = vi.fn();
    render(<Composer channelId="s1" onSubmit={onSubmit} commands={commands(run)} />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '/', selectionStart: 1 } });
    expect(screen.getAllByRole('option')).toHaveLength(3);
    fireEvent.change(box, { target: { value: '/zlc', selectionStart: 4 } });
    expect(screen.getAllByRole('option')[0]!.textContent).toContain('/zleć');
    fireEvent.change(box, { target: { value: '/zad', selectionStart: 4 } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(box.value).toBe('/zadanie ');
    expect(screen.queryByRole('listbox', { name: 'Polecenia' })).toBeNull();
    fireEvent.change(box, { target: { value: '/zadanie Raport za listopad', selectionStart: 27 } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(run).toHaveBeenCalledWith({ text: 'Raport za listopad', body: 'Raport za listopad', mentions: [] }));
    expect(onSubmit).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(box.value).toBe(''));
  });

  it('inserts a skill request with the agent mention; Esc closes the menu; unknown „/x” is sent as text', async () => {
    const onSubmit = vi.fn();
    render(<Composer channelId="s2" onSubmit={onSubmit} commands={commands()} />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: '/rap', selectionStart: 4 } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(box.value).toBe('@Code Reviewer użyj skilla „raport”: ');
    fireEvent.change(box, { target: { value: '@Code Reviewer użyj skilla „raport”: Q3', selectionStart: 40 } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith('@[Code Reviewer](agent:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa) użyj skilla „raport”: Q3', []));
    fireEvent.change(box, { target: { value: '/etc', selectionStart: 4 } });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Polecenia' })).toBeNull();
    fireEvent.change(box, { target: { value: '/etc/hosts', selectionStart: 10 } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onSubmit).toHaveBeenLastCalledWith('/etc/hosts', []));
  });

  it('turns Send into „Zatrzymaj · Esc” while an agent works; typing still sends', async () => {
    const onStop = vi.fn();
    const onSubmit = vi.fn();
    render(<Composer channelId="s3" onSubmit={onSubmit} stop={{ title: 'Zatrzymaj odpowiedź: Code Reviewer (Esc)', onStop }} />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(screen.getByRole('button', { name: 'Zatrzymaj (Esc)' })).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(onStop).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('composer-stop'));
    expect(onStop).toHaveBeenCalledTimes(2);
    fireEvent.change(box, { target: { value: 'jeszcze jedno', selectionStart: 13 } });
    expect(screen.queryByTestId('composer-stop')).toBeNull();
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(onStop).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith('jeszcze jedno', []));
  });
});

describe('Composer attach menu', () => {
  it('opens a menu with the ways to attach; "Prześlij plik" and "Zdjęcie lub wideo" open their pickers', () => {
    render(<Composer channelId="am1" onSubmit={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'Dodaj' });
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.click(trigger);
    const labels = screen.getAllByRole('menuitem').map((i) => i.textContent);
    expect(labels.slice(0, 3)).toEqual(['Prześlij plik', 'Zdjęcie lub wideo', 'Z Plików']);
    const anyFile = screen.getByTestId('composer-file-input') as HTMLInputElement;
    const media = screen.getByTestId('composer-media-input') as HTMLInputElement;
    expect(media.accept).toBe('image/*,video/*');
    const clickAny = vi.spyOn(anyFile, 'click');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Prześlij plik' }));
    expect(clickAny).toHaveBeenCalled();
    fireEvent.click(trigger);
    const clickMedia = vi.spyOn(media, 'click');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Zdjęcie lub wideo' }));
    expect(clickMedia).toHaveBeenCalled();
  });

  it('"Z Plików" lists shared files and attaches a fresh copy of the picked one', async () => {
    uploads.length = 0;
    const fetchMock = vi.fn(async () => new Response(new Blob(['# plan'], { type: 'text/markdown' })));
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(<Composer channelId="am2" onSubmit={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Dodaj' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Z Plików' }));
      const row = await screen.findByRole('button', { name: /^plan\.md/ });
      expect(row.textContent).toContain('#design');
      fireEvent.click(row);
      await vi.waitFor(() => expect(uploads.map((u) => u.file.name)).toEqual(['plan.md']));
      expect(fetchMock).toHaveBeenCalledWith('/api/chat/attachments/f1/plan.md', expect.objectContaining({ credentials: 'include' }));
      expect(uploads[0]!.file.type).toBe('text/markdown');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('offers the clipboard only where the browser can read images, and says when there is none', async () => {
    const read = vi.fn(async () => [{ types: ['text/plain'], getType: vi.fn() }]);
    vi.stubGlobal('ClipboardItem', class {});
    Object.defineProperty(navigator, 'clipboard', { value: { read }, configurable: true });
    try {
      render(<Composer channelId="am3" onSubmit={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: 'Dodaj' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Obraz ze schowka' }));
      await vi.waitFor(() => expect(toastInfo).toHaveBeenCalledWith('W schowku nie ma obrazu', expect.anything()));
      expect(uploads.some((u) => u.file.name.startsWith('Wklejony'))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});

describe('Composer field and keyboard help (D70)', () => {
  it('has no hint line under the field: the keys are in the "+" menu and read out with the field', () => {
    const cmd = [{ name: 'zadanie', title: 'Utwórz zadanie', description: 'z tekstu', group: 'actions' as const, run: vi.fn() }];
    render(<Composer channelId="h1" onSubmit={vi.fn()} commands={cmd} />);
    const box = screen.getByRole('textbox');
    expect(screen.queryByTestId('composer-hints')).toBeNull();
    const hint = document.getElementById(box.getAttribute('aria-describedby') ?? '');
    expect(hint?.className).toContain('sr-only');
    expect(hint?.textContent).toContain('Shift+Enter');
    fireEvent.click(screen.getByRole('button', { name: 'Dodaj' }));
    const hints = screen.getByTestId('composer-hints');
    for (const text of ['Wyślij', 'Nowa linia', 'Wspomnij osobę lub agenta', 'Polecenia']) expect(hints.textContent).toContain(text);
    expect(hints.textContent).toContain('Pliki możesz wkleić lub upuścić');
  });

  it('keeps the keys: Enter sends, Shift+Enter does not; the send button turns honey once there is text', async () => {
    const onSubmit = vi.fn();
    render(<Composer channelId="h2" onSubmit={onSubmit} />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    const send = screen.getByTestId('composer-send') as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(send.className).toContain('rounded-sm');
    expect(send.className).not.toContain('btn-primary');
    expect(send.className).toContain('bg-selected');
    fireEvent.change(box, { target: { value: 'pierwsza linia', selectionStart: 14 } });
    expect(send.disabled).toBe(false);
    expect(send.className).toContain('btn-primary');
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith('pierwsza linia', []));
  });

  it('an edited message (compact) has no "+" menu and no spoken hint', () => {
    render(<Composer channelId="h3" onSubmit={vi.fn()} initial={{ text: 'stare', mentions: [] }} compact onCancel={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Dodaj' })).toBeNull();
    expect(screen.getByRole('textbox').getAttribute('aria-describedby')).toBeNull();
  });
});

describe('Composer bar (D82)', () => {
  it('puts the field over a bar of "+", the tools and Send; ⇧Tab switches "Plan" and the message carries it once', async () => {
    const { composerOptions } = await import('@/lib/composer-options');
    const onSubmit = vi.fn();
    render(<Composer channelId="d82" onSubmit={onSubmit} tools={<span>tools here</span>} />);
    const bar = screen.getByTestId('composer-bar');
    expect(bar.textContent).toContain('tools here');
    expect(within(bar).getByRole('button', { name: 'Dodaj' })).toBeTruthy();
    expect(within(bar).getByTestId('composer-send')).toBeTruthy();
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(bar.contains(box)).toBe(false);

    expect(fireEvent.keyDown(box, { key: 'Tab', shiftKey: true })).toBe(true);
    expect(composerOptions.get('d82:').planFirst).toBe(false);

    const off = composerOptions.offerPlan('d82:');
    expect(fireEvent.keyDown(box, { key: 'Tab', shiftKey: true })).toBe(false);
    expect(composerOptions.get('d82:').planFirst).toBe(true);
    fireEvent.change(box, { target: { value: 'zaplanuj to', selectionStart: 11 } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith('zaplanuj to', [], { planFirst: true }));
    await vi.waitFor(() => expect(composerOptions.get('d82:').planFirst).toBe(false));

    fireEvent.change(box, { target: { value: 'dalej', selectionStart: 5 } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onSubmit).toHaveBeenLastCalledWith('dalej', []));
    off();
    expect(composerOptions.planAvailable('d82:')).toBe(false);
  });

  it('keeps "Plan" when sending failed', async () => {
    const { composerOptions } = await import('@/lib/composer-options');
    const onSubmit = vi.fn(() => false);
    render(<Composer channelId="d82b" onSubmit={onSubmit} tools={<span />} />);
    composerOptions.set('d82b:', { planFirst: true });
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'x', selectionStart: 1 } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(composerOptions.get('d82b:').planFirst).toBe(true);
    composerOptions.clear('d82b:');
  });
});

describe('One composer everywhere (PLQ-627)', () => {
  it('a conversation of people only gets the same bar: "+" and Send, no agent controls', () => {
    render(<Composer channelId="p627a" onSubmit={vi.fn()} />);
    const bar = screen.getByTestId('composer-bar');
    expect(within(bar).getByRole('button', { name: 'Dodaj' })).toBeTruthy();
    expect(within(bar).getByTestId('composer-send')).toBeTruthy();
    expect(screen.getByTestId('composer-tools').textContent).toBe('');
    expect(bar.contains(screen.getByRole('textbox'))).toBe(false);
  });

  it('a thread reply and an edited message stay one row', () => {
    render(<Composer channelId="p627b" threadId="t1" onSubmit={vi.fn()} compact />);
    expect(screen.queryByTestId('composer-bar')).toBeNull();
    cleanup();
    render(<Composer channelId="p627b" onSubmit={vi.fn()} initial={{ text: 'x', mentions: [] }} onCancel={vi.fn()} />);
    expect(screen.queryByTestId('composer-bar')).toBeNull();
  });

  it('has no row above the field; the place picked in the bar goes with every message, "Plan" only once', async () => {
    const { composerOptions } = await import('@/lib/composer-options');
    const onSubmit = vi.fn();
    render(<Composer channelId="d83" onSubmit={onSubmit} tools={<span>shop-web · MacBook</span>} />);
    expect(screen.queryByTestId('composer-context')).toBeNull();
    expect(screen.getByTestId('composer-tools').textContent).toBe('shop-web · MacBook');
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    composerOptions.set('d83:', { planFirst: true, runnerTarget: 'device:x', repoId: 'r1' });
    fireEvent.change(box, { target: { value: 'one', selectionStart: 3 } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith('one', [], { planFirst: true, runnerTarget: 'device:x', repoId: 'r1' }));
    fireEvent.change(box, { target: { value: 'two', selectionStart: 3 } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onSubmit).toHaveBeenLastCalledWith('two', [], { planFirst: false, runnerTarget: 'device:x', repoId: 'r1' }));
    composerOptions.set('d83:', { runnerTarget: undefined, repoId: undefined });
  });
});

describe('Guide window composer (PLQ-800)', () => {
  it('puts the tools beside "+" instead of a row of their own', () => {
    render(<Composer channelId="p800" onSubmit={vi.fn()} tools={<button type="button">settings</button>} toolsAtStart />);
    const add = screen.getByRole('button', { name: 'Dodaj' });
    const settings = screen.getByRole('button', { name: 'settings' });
    expect(add.parentElement?.parentElement?.contains(settings)).toBe(true);
    expect(screen.getByTestId('composer-tools').textContent).toBe('');
  });
});
