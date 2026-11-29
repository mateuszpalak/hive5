import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, type ReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, unlink, utimes } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { once } from 'node:events';
import { HttpError } from '../../sdk.ts';
import { imageSize, isTextMime, looksLikeText, PREVIEWABLE_IMAGE_TYPES, SNIFF_BYTES, sniffMime } from './sniff.ts';

/**
 * Content-addressed blob store under `<dataDir>/files`:
 *
 *   blobs/<namespace>/<aa>/<sha256>          the bytes (written once, deduplicated per namespace)
 *   thumbs/<namespace>/<aa>/<sha256>.webp    image previews
 *   tmp/<uuid>                               uploads in progress (renamed atomically when complete)
 *
 * Paths are built only from a validated namespace and a hex digest — user input (file names)
 * never reaches the file system, so path traversal is impossible by construction. Reference
 * counting is the caller's job (`remove` when no record points at the digest any more).
 */

export const SHA256_RE = /^[0-9a-f]{64}$/;
export const NAMESPACE_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const THUMBNAIL_MAX_PX = 480;
/** decoding bigger images is refused (decompression bombs) */
const MAX_INPUT_PIXELS = 100_000_000;

export class FileTooLargeError extends HttpError {
  constructor(maxBytes: number) {
    super(413, 'file_too_large', `Plik jest za duży (maksymalnie ${formatBytes(maxBytes)})`);
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n % (1024 * 1024) === 0 ? 0 : 1)} MB`;
}

export interface WrittenBlob {
  sha256: string;
  size: number;
  mimeType: string;
  width: number | null;
  height: number | null;
  /** first bytes of the content (≤ SNIFF_BYTES) */
  head: Buffer;
  /** beginning of a text file decoded as UTF-8 (≤ TEXT_PREVIEW_CHARS) — search index; null for binaries */
  textPreview: string | null;
}

export const TEXT_PREVIEW_CHARS = 32 * 1024;

type SharpFactory = typeof import('sharp').default;
let sharpLoader: Promise<SharpFactory | null> | null = null;

/** sharp is optional (native module): without it uploads work, only thumbnails are skipped. */
export function loadSharp(): Promise<SharpFactory | null> {
  sharpLoader ??= import('sharp').then(
    (m) => m.default,
    () => null,
  );
  return sharpLoader;
}

export class BlobStore {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  blobPath(namespace: string, sha256: string): string {
    assertKey(namespace, sha256);
    return join(this.root, 'blobs', namespace, sha256.slice(0, 2), sha256);
  }

  thumbnailPath(namespace: string, sha256: string): string {
    assertKey(namespace, sha256);
    return join(this.root, 'thumbs', namespace, sha256.slice(0, 2), `${sha256}.webp`);
  }

  /**
   * Stream `source` to disk while hashing it. Fails with 413 as soon as more than `maxBytes`
   * arrive (the partial file is removed). The content type is sniffed from the first bytes.
   */
  async write(namespace: string, source: AsyncIterable<Uint8Array>, opts: { name: string; maxBytes: number }): Promise<WrittenBlob> {
    if (!NAMESPACE_RE.test(namespace)) throw new Error(`invalid namespace: ${namespace}`);
    const tmpDir = join(this.root, 'tmp');
    await mkdir(tmpDir, { recursive: true });
    const tmp = join(tmpDir, randomUUID());
    const out = createWriteStream(tmp, { flags: 'wx', mode: 0o600 });
    const hash = createHash('sha256');
    const headParts: Buffer[] = [];
    let headLen = 0;
    let size = 0;
    try {
      for await (const chunk of source) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buf.length;
        if (size > opts.maxBytes) throw new FileTooLargeError(opts.maxBytes);
        hash.update(buf);
        if (headLen < SNIFF_BYTES) {
          const part = buf.subarray(0, SNIFF_BYTES - headLen);
          headParts.push(part);
          headLen += part.length;
        }
        if (!out.write(buf)) await once(out, 'drain');
      }
      out.end();
      await once(out, 'close');
    } catch (err) {
      // wait for the fd to close (it may still be opening) before removing the partial file
      if (!out.closed) {
        const closed = once(out, 'close').catch(() => {});
        out.destroy();
        await closed;
      }
      await unlink(tmp).catch(() => {});
      throw err;
    }
    const sha256 = hash.digest('hex');
    const target = this.blobPath(namespace, sha256);
    await mkdir(dirname(target), { recursive: true });
    if (await exists(target)) {
      // same content already stored: keep it, refresh mtime so a concurrent `remove(minAgeMs)` spares it
      await unlink(tmp);
      const now = new Date();
      await utimes(target, now, now).catch(() => {});
    } else await rename(tmp, target);

    const head = Buffer.concat(headParts);
    const mimeType = sniffMime(head, opts.name);
    let dims = PREVIEWABLE_IMAGE_TYPES.has(mimeType) ? imageSize(head, mimeType) : null;
    if (PREVIEWABLE_IMAGE_TYPES.has(mimeType)) {
      const meta = await this.#imageMeta(target);
      if (meta) dims = meta;
    }
    const textPreview =
      isTextMime(mimeType) && looksLikeText(head)
        ? new TextDecoder('utf-8')
            .decode(head)
            .replace(/^\uFEFF/, '')
            .replaceAll('\0', '')
            .slice(0, TEXT_PREVIEW_CHARS)
        : null;
    return { sha256, size, mimeType, width: dims?.width ?? null, height: dims?.height ?? null, head, textPreview };
  }

  /** Displayed size (EXIF orientation applied) via sharp, when available. */
  async #imageMeta(path: string): Promise<{ width: number; height: number } | null> {
    const sharp = await loadSharp();
    if (!sharp) return null;
    try {
      const m = await sharp(path, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
      if (!m.width || !m.height) return null;
      const rotated = (m.orientation ?? 1) >= 5;
      return rotated ? { width: m.height, height: m.width } : { width: m.width, height: m.height };
    } catch {
      return null;
    }
  }

  async has(namespace: string, sha256: string): Promise<boolean> {
    return exists(this.blobPath(namespace, sha256));
  }

  async size(namespace: string, sha256: string): Promise<number | null> {
    try {
      return (await stat(this.blobPath(namespace, sha256))).size;
    } catch {
      return null;
    }
  }

  open(namespace: string, sha256: string, range?: { start: number; end: number }): ReadStream {
    return createReadStream(this.blobPath(namespace, sha256), range ?? {});
  }

  read(namespace: string, sha256: string): Promise<Buffer> {
    return readFile(this.blobPath(namespace, sha256));
  }

  /**
   * Path of the WEBP preview (≤ THUMBNAIL_MAX_PX, EXIF-rotated, first frame), created on first
   * use. Null when the blob is not a decodable image or sharp is unavailable.
   */
  async thumbnail(namespace: string, sha256: string): Promise<string | null> {
    const path = this.thumbnailPath(namespace, sha256);
    if (await exists(path)) return path;
    const sharp = await loadSharp();
    const source = this.blobPath(namespace, sha256);
    if (!sharp || !(await exists(source))) return null;
    await mkdir(dirname(path), { recursive: true });
    const tmp = join(this.root, 'tmp', `${randomUUID()}.webp`);
    await mkdir(dirname(tmp), { recursive: true });
    try {
      await sharp(source, { limitInputPixels: MAX_INPUT_PIXELS, animated: false })
        .rotate()
        .resize(THUMBNAIL_MAX_PX, THUMBNAIL_MAX_PX, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 78 })
        .toFile(tmp);
      await rename(tmp, path);
      return path;
    } catch {
      await unlink(tmp).catch(() => {});
      return null;
    }
  }

  /**
   * Delete a blob and its preview. With `minAgeMs` a blob written (or re-uploaded) more recently
   * is kept — protects a deduplicated upload racing with the deletion of an older reference; the
   * periodic sweep collects it later. Returns whether it was removed.
   */
  async remove(namespace: string, sha256: string, opts: { minAgeMs?: number } = {}): Promise<boolean> {
    const path = this.blobPath(namespace, sha256);
    if (opts.minAgeMs) {
      const s = await stat(path).catch(() => null);
      if (s && Date.now() - s.mtimeMs < opts.minAgeMs) return false;
    }
    await rm(path, { force: true });
    await rm(this.thumbnailPath(namespace, sha256), { force: true });
    return true;
  }

  /** All digests stored in a namespace (garbage collection of blobs without records). */
  async list(namespace: string): Promise<string[]> {
    if (!NAMESPACE_RE.test(namespace)) return [];
    const base = join(this.root, 'blobs', namespace);
    const out: string[] = [];
    for (const dir of await readdir(base).catch(() => [] as string[])) {
      if (!/^[0-9a-f]{2}$/.test(dir)) continue;
      for (const f of await readdir(join(base, dir)).catch(() => [] as string[])) if (SHA256_RE.test(f)) out.push(f);
    }
    return out;
  }

  /** Remove uploads that were interrupted (tmp files older than `olderThanMs`). */
  async cleanTmp(olderThanMs = 3600_000): Promise<number> {
    const dir = join(this.root, 'tmp');
    let removed = 0;
    for (const f of await readdir(dir).catch(() => [] as string[])) {
      const p = join(dir, f);
      const s = await stat(p).catch(() => null);
      if (s && Date.now() - s.mtimeMs > olderThanMs) {
        await rm(p, { force: true });
        removed++;
      }
    }
    return removed;
  }
}

function assertKey(namespace: string, sha256: string): void {
  if (!NAMESPACE_RE.test(namespace)) throw new Error(`invalid namespace: ${namespace}`);
  if (!SHA256_RE.test(sha256)) throw new Error('invalid digest');
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}
