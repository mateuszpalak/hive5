import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Attachment } from '@hive/contracts';

vi.mock('@/lib/api', () => ({ apiUrl: (p: string) => `http://hive.test${p}` }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/attachment-src')),
}));
vi.mock('../api', () => ({ chatApi: { attachmentLink: vi.fn() } }));

import { AttachmentList } from './AttachmentList';

afterEach(cleanup);

const img = (id: string, name: string): Attachment => ({
  id,
  name,
  mimeType: 'image/png',
  size: 2048,
  url: `/api/chat/attachments/${id}/${name}`,
  thumbnailUrl: `/api/chat/attachments/${id}/${name}?thumb=1`,
  width: 800,
  height: 600,
});

describe('AttachmentList', () => {
  it('shows image tiles with thumbnails and cards for other files', () => {
    render(
      <AttachmentList
        attachments={[img('i1', 'a.png'), img('i2', 'b.png'), { id: 'f1', name: 'raport.pdf', mimeType: 'application/pdf', size: 3 * 1024 * 1024, url: '/api/chat/attachments/f1/raport.pdf' }]}
      />,
    );
    const thumbs = screen.getAllByRole('img') as HTMLImageElement[];
    expect(thumbs.map((t) => t.src)).toEqual(['http://hive.test/api/chat/attachments/i1/a.png?thumb=1', 'http://hive.test/api/chat/attachments/i2/b.png?thumb=1']);
    expect(screen.getByText('raport.pdf')).toBeTruthy();
    expect(screen.getByText('Dokument PDF · 3 MB')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pobierz raport.pdf' })).toBeTruthy();
  });

  it('opens the lightbox, navigates with arrows and closes with Escape', () => {
    render(<AttachmentList attachments={[img('i1', 'a.png'), img('i2', 'b.png')]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Podgląd obrazu a.png' }));
    const dialog = screen.getByRole('dialog', { name: 'Podgląd: a.png' });
    expect(dialog.textContent).toContain('1 z 2');
    expect(dialog.textContent).toContain('800×600');
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(screen.getByRole('dialog', { name: 'Podgląd: b.png' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Następny obraz' }));
    expect(screen.getByRole('dialog', { name: 'Podgląd: a.png' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps focus on the control in use while paging through images (PLQ-497)', () => {
    render(<AttachmentList attachments={[img('i1', 'a.png'), img('i2', 'b.png')]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Podgląd obrazu a.png' }));
    const next = screen.getByRole('button', { name: 'Następny obraz' });
    next.focus();
    fireEvent.click(next);
    expect(screen.getByRole('dialog', { name: 'Podgląd: b.png' })).toBeTruthy();
    expect(document.activeElement).toBe(next);
  });

  it('marks attachments matched by search', () => {
    render(<AttachmentList attachments={[{ id: 'f1', name: 'x.zip', mimeType: 'application/zip', size: 1, url: '/x' }]} highlightIds={['f1']} />);
    expect(screen.getByText('x.zip').closest('div.flex')?.className).toContain('ring-accent');
  });
});
