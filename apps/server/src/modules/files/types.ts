import type { ReadStream } from 'node:fs';
import type { WrittenBlob } from './store.ts';

export type { FilesLimits, PrepareRunInputOptions, RunInput, RunInputFile, RunInputImage } from '@hive/contracts';
export type { WrittenBlob } from './store.ts';

declare module '@hive/contracts' {
  interface FilesService {
    write(namespace: string, source: AsyncIterable<Uint8Array>, opts: { name: string; maxBytes?: number }): Promise<WrittenBlob>;
    has(namespace: string, sha256: string): Promise<boolean>;
    open(namespace: string, sha256: string, range?: { start: number; end: number }): ReadStream;
    read(namespace: string, sha256: string): Promise<Buffer>;
    size(namespace: string, sha256: string): Promise<number | null>;
    thumbnail(namespace: string, sha256: string): Promise<string | null>;
    remove(namespace: string, sha256: string, opts?: { minAgeMs?: number }): Promise<boolean>;
    list(namespace: string): Promise<string[]>;
  }
}

export type { FilesService } from '@hive/contracts';
