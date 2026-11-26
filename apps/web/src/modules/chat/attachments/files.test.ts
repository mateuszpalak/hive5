import { describe, expect, it } from 'vitest';
import { checkFiles, fileKind, filesFromDataTransfer, formatBytes, hasFiles, isPlayable, isPreviewableImage, kindLabel } from './files';

describe('attachment helpers', () => {
  it('formats sizes in Polish notation', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('2 KB');
    expect(formatBytes(1024 * 1024)).toBe('1 MB');
    expect(formatBytes(2.5 * 1024 * 1024)).toBe('2,5 MB');
  });

  it('classifies files', () => {
    expect(fileKind('image/png')).toBe('image');
    expect(fileKind('application/pdf')).toBe('pdf');
    expect(fileKind('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe('sheet');
    expect(fileKind('application/octet-stream', 'raport.docx')).toBe('doc');
    expect(fileKind('application/zip')).toBe('archive');
    expect(fileKind('application/json')).toBe('text');
    expect(kindLabel({ mimeType: 'image/png', name: 'a.png' })).toBe('Obraz PNG');
    expect(kindLabel({ mimeType: 'application/pdf', name: 'a.pdf' })).toBe('Dokument PDF');
    expect(isPreviewableImage({ mimeType: 'image/svg+xml', thumbnailUrl: null })).toBe(false);
    expect(isPreviewableImage({ mimeType: 'image/heic', thumbnailUrl: '/t' })).toBe(true);
    expect(isPlayable({ mimeType: 'video/mp4' })).toBe('video');
    expect(isPlayable({ mimeType: 'video/x-msvideo' })).toBeNull();
  });

  it('names pasted screenshots and detects file drags', () => {
    const shot = new File(['x'], 'image.png', { type: 'image/png' });
    const named = new File(['y'], 'raport.pdf', { type: 'application/pdf' });
    const dt = { files: [shot, named], items: [], types: ['Files'] } as unknown as DataTransfer;
    const files = filesFromDataTransfer(dt, new Date('2026-11-26T08:30:15Z'));
    expect(files.map((f) => f.name)).toEqual(['Wklejony obraz 2026-11-26 08.30.15.png', 'raport.pdf']);
    expect(hasFiles(dt)).toBe(true);
    expect(hasFiles({ types: ['text/plain'] } as unknown as DataTransfer)).toBe(false);
    expect(filesFromDataTransfer(null)).toEqual([]);
  });

  it('checks size and count limits', () => {
    const f = (name: string, size: number) => new File([new Uint8Array(size)], name);
    const r = checkFiles([f('a', 10), f('big', 2000), f('b', 10), f('c', 10)], { maxBytes: 1000, perMessage: 3 }, 1);
    expect(r.accepted.map((x) => x.name)).toEqual(['a', 'b']);
    expect(r.rejected).toEqual([
      { name: 'big', reason: 'za duży (maks. 1000 B)' },
      { name: 'c', reason: 'maksymalnie 3 plików w wiadomości' },
    ]);
  });
});
