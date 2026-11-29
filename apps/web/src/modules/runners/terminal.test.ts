import { describe, expect, it } from 'vitest';
import { decodeBase64, screenToAnsi } from './TerminalView';

describe('terminal view helpers', () => {
  it('paints a screen snapshot with the cursor', () => {
    const ansi = screenToAnsi({ cols: 10, rows: 2, lines: ['$ ls   ', 'a.txt'], cursor: { row: 1, col: 5, visible: true }, title: null });
    expect(ansi).toBe('\x1b[H\x1b[2J$ ls\r\na.txt\x1b[2;6H\x1b[?25h');
  });
  it('decodes base64 output to bytes', () => {
    expect([...decodeBase64(btoa('abc'))]).toEqual([97, 98, 99]);
    expect(new TextDecoder().decode(decodeBase64('xYLDs2Q='))).toBe('łód');
  });
});
