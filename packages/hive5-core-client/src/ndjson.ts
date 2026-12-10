import { CORE_MAX_LINE_BYTES } from './protocol.ts';

export class LineTooLongError extends Error {
  override name = 'LineTooLongError';
}

export class NdjsonDecoder {
  readonly #max: number;
  #parts: Buffer[] = [];
  #size = 0;

  constructor(maxLineBytes: number = CORE_MAX_LINE_BYTES) {
    this.#max = maxLineBytes;
  }

  push(chunk: Buffer | string): string[] {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    const lines: string[] = [];
    let start = 0;
    for (let i = buf.indexOf(0x0a); i !== -1; i = buf.indexOf(0x0a, start)) {
      const piece = buf.subarray(start, i);
      this.#append(piece);
      const line = Buffer.concat(this.#parts, this.#size).toString('utf8').replace(/\r$/, '');
      this.#parts = [];
      this.#size = 0;
      if (line.trim()) lines.push(line);
      start = i + 1;
    }
    if (start < buf.length) this.#append(buf.subarray(start));
    return lines;
  }

  #append(piece: Buffer): void {
    if (this.#size + piece.length > this.#max) {
      this.#parts = [];
      this.#size = 0;
      throw new LineTooLongError(`NDJSON line exceeds ${this.#max} bytes`);
    }
    if (piece.length) {
      this.#parts.push(Buffer.from(piece));
      this.#size += piece.length;
    }
  }

  get pending(): number {
    return this.#size;
  }
}

export function encodeLine(message: unknown): string {
  return `${JSON.stringify(message)}\n`;
}
