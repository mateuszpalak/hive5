import type { ReadStream } from 'node:fs';
import type { WrittenBlob } from './store.ts';

export type { FilesLimits, PrepareRunInputOptions, RunInput, RunInputFile, RunInputImage } from '@hive/contracts';
export type { WrittenBlob } from './store.ts';

/**
 * `files` service: storage of uploaded content (content-addressed blobs per namespace, MIME
 * sniffing, image thumbnails), signed short-lived URLs and agent run input built from chat
 * attachments. Records (who may see a file) belong to the module that owns the upload — chat
 * keeps `chat_attachments` and uses namespace `chat`.
 *
 * The portable part (limits, signed URLs, run input) is `FilesService` in @hive/contracts; the
 * storage API below uses Node streams/Buffers and is added for server modules by declaration
 * merging.
 */
declare module '@hive/contracts' {
  interface FilesService {
    /** stream an upload into `namespace`; 413 `file_too_large` above `maxBytes` (default: limits) */
    write(namespace: string, source: AsyncIterable<Uint8Array>, opts: { name: string; maxBytes?: number }): Promise<WrittenBlob>;
    has(namespace: string, sha256: string): Promise<boolean>;
    open(namespace: string, sha256: string, range?: { start: number; end: number }): ReadStream;
    read(namespace: string, sha256: string): Promise<Buffer>;
    size(namespace: string, sha256: string): Promise<number | null>;
    /** WEBP preview path (created lazily) or null */
    thumbnail(namespace: string, sha256: string): Promise<string | null>;
    /** delete bytes + preview (callers check their own references first) */
    remove(namespace: string, sha256: string, opts?: { minAgeMs?: number }): Promise<boolean>;
    list(namespace: string): Promise<string[]>;
  }
}

export type { FilesService } from '@hive/contracts';
