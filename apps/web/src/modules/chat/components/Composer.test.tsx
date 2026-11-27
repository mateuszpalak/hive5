import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render as rtlRender, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import type { Attachment } from '@hive/contracts';

const discard = vi.fn(async (_id: string) => {});
vi.mock('@/shell', () => ({
  ws: { sendTyping: vi.fn() },
  useSession: () => ({ org: { id: 'org-1' } }),
  api: { get: vi.fn(async () => ({ maxBytes: 1000, perMessage: 2 })), post: vi.fn(), delete: vi.fn(async () => undefined) },
  apiUrl: (p: string) => p,
  platform: { isNative: false, token: () => null },
  ApiError: class extends Error {},
}));
vi.mock('../api', () => ({
  chatKeys: { attachmentConfig: () => ['chat', 'attachments', 'config'] },
  chatApi: { attachmentConfig: async () => ({ maxBytes: 1000, perMessage: 2 }), discardAttachment: (id: string) => discard(id) },
}));
const uploads: { file: File; resolve: (a: Attachment) => void; reject: (e: Error) => void; onProgress?: (f: number) => void }[] = [];
vi.mock('../attachments/upload', () => ({
  uploadAttachment: (file: File, opts: { onProgress?: (f: number) => void }) =>
    new Promise<Attachment>((resolve, reject) => uploads.push({ file, resolve, reject, ...(opts.onProgress ? { onProgress: opts.onProgress } : {}) })),
}));
const toastError = vi.fn();
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: { error: (...a: unknown[]) => toastError(...a), success: vi.fn(), info: vi.fn() } }));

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
    // limit from the server config: 1000 bytes, 2 files per message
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
