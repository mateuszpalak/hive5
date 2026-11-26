import { describe, expect, it } from 'vitest';
import { extensionOf, imageSize, isTextMime, looksLikeText, sniffMime } from './sniff.ts';

const bytes = (...v: number[]) => new Uint8Array(v);
const text = (s: string) => new TextEncoder().encode(s);

const PNG_1x2 = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 2, 8, 6, 0, 0, 0);

describe('sniffMime', () => {
  it('detects binary formats by signature regardless of the name', () => {
    expect(sniffMime(PNG_1x2, 'photo.txt')).toBe('image/png');
    expect(sniffMime(bytes(0xff, 0xd8, 0xff, 0xe0), 'x')).toBe('image/jpeg');
    expect(sniffMime(text('GIF89a\x01\x00\x01\x00'), 'a.gif')).toBe('image/gif');
    expect(sniffMime(text('%PDF-1.7\n'), 'raport')).toBe('application/pdf');
    expect(sniffMime(bytes(0x50, 0x4b, 0x03, 0x04, ...text('word/document.xml')), 'a.zip')).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(sniffMime(bytes(0x50, 0x4b, 0x03, 0x04, 1, 2, 3), 'a.docx')).toBe('application/zip');
    expect(sniffMime(bytes(0x7f, 0x45, 0x4c, 0x46, 2, 1), 'innocent.png')).toBe('application/x-executable');
  });

  it('types text by extension but never trusts it for binaries', () => {
    expect(sniffMime(text('# Tytuł\n\nTreść'), 'notatki.md')).toBe('text/markdown');
    expect(sniffMime(text('{"a":1}'), 'dane.json')).toBe('application/json');
    expect(sniffMime(text('zwykły tekst zażółć'), 'bez-rozszerzenia')).toBe('text/plain');
    expect(sniffMime(text('<!DOCTYPE html><script>alert(1)</script>'), 'nie-html.txt')).toBe('text/plain');
    expect(sniffMime(text('<!DOCTYPE html><script>alert(1)</script>'), 'bez')).toBe('text/html');
    expect(sniffMime(text('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'logo')).toBe('image/svg+xml');
    expect(sniffMime(bytes(1, 2, 0, 4, 5), 'dane.json')).toBe('application/octet-stream');
    expect(sniffMime(text('FROM node:26'), 'Dockerfile')).toBe('text/plain');
  });

  it('treats a truncated UTF-8 tail as text', () => {
    const b = text('zażółć gęślą jaźń');
    expect(looksLikeText(b.subarray(0, b.length - 1))).toBe(true);
    expect(looksLikeText(bytes(0xc3, 0x28, 0x41, 0x42, 0x43, 0x44))).toBe(false);
  });

  it('knows extensions and text types', () => {
    expect(extensionOf('a/b/Raport.Final.PDF')).toBe('pdf');
    expect(extensionOf('.gitignore')).toBe('.gitignore');
    expect(isTextMime('text/x-python')).toBe(true);
    expect(isTextMime('application/json')).toBe(true);
    expect(isTextMime('application/pdf')).toBe(false);
  });
});

describe('imageSize', () => {
  it('reads PNG, GIF and JPEG headers', () => {
    expect(imageSize(PNG_1x2, 'image/png')).toEqual({ width: 1, height: 2 });
    expect(imageSize(text('GIF89a\x03\x00\x04\x00'), 'image/gif')).toEqual({ width: 3, height: 4 });
    // SOI, APP0 (len 4), SOF0 (len 11): height 0x0102, width 0x0304
    const jpeg = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0x01, 0x02, 0x03, 0x04, 3, 0, 0, 0);
    expect(imageSize(jpeg, 'image/jpeg')).toEqual({ width: 0x0304, height: 0x0102 });
    expect(imageSize(bytes(0xff, 0xd8), 'image/jpeg')).toBeNull();
  });
});
