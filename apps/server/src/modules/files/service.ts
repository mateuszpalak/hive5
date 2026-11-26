import type { Attachment, RunAttachment } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { filesLimitsFromEnv, type FilesLimits } from './config.ts';
import { prepareRunInput, type PrepareRunInputOptions, type RunInput } from './run-input.ts';
import { UrlSigner } from './signing.ts';
import { BlobStore, type WrittenBlob } from './store.ts';
import type { FilesService } from './types.ts';

export const RUN_ATTACHMENT_URL_TTL_S = 3600;

export class Files implements FilesService {
  readonly store: BlobStore;
  readonly signer: UrlSigner;
  readonly #limits: FilesLimits;
  readonly #ctx: Pick<ModuleContext, 'services'>;

  constructor(ctx: Pick<ModuleContext, 'services'>, opts: { root: string; secret: string; limits?: FilesLimits; now?: () => number }) {
    this.#ctx = ctx;
    this.store = new BlobStore(opts.root);
    this.signer = new UrlSigner(opts.secret, opts.now ? { now: opts.now } : {});
    this.#limits = opts.limits ?? filesLimitsFromEnv();
  }

  limits(): FilesLimits {
    return { ...this.#limits };
  }

  write(namespace: string, source: AsyncIterable<Uint8Array>, opts: { name: string; maxBytes?: number }): Promise<WrittenBlob> {
    return this.store.write(namespace, source, { name: opts.name, maxBytes: opts.maxBytes ?? this.#limits.maxBytes });
  }

  has(namespace: string, sha256: string) {
    return this.store.has(namespace, sha256);
  }

  open(namespace: string, sha256: string, range?: { start: number; end: number }) {
    return this.store.open(namespace, sha256, range);
  }

  read(namespace: string, sha256: string) {
    return this.store.read(namespace, sha256);
  }

  size(namespace: string, sha256: string) {
    return this.store.size(namespace, sha256);
  }

  thumbnail(namespace: string, sha256: string) {
    return this.store.thumbnail(namespace, sha256);
  }

  remove(namespace: string, sha256: string, opts?: { minAgeMs?: number }) {
    return this.store.remove(namespace, sha256, opts);
  }

  list(namespace: string) {
    return this.store.list(namespace);
  }

  signUrl(path: string, opts: { ttlSeconds?: number } = {}) {
    return this.signer.sign(path, { ttlSeconds: opts.ttlSeconds ?? this.#limits.signedUrlTtlSeconds });
  }

  verifyUrl(path: string, query: { exp?: unknown; sig?: unknown; scope?: unknown }) {
    return this.signer.verify(path, query);
  }

  async prepareRunInput(opts: PrepareRunInputOptions): Promise<RunInput> {
    const chat = this.#ctx.services.optional('chat');
    const read = async (id: string) => (chat?.readAttachment ? await chat.readAttachment(id) : null);
    return prepareRunInput(read, opts);
  }

  toRunAttachments(attachments: Attachment[], opts: { ttlSeconds?: number } = {}): RunAttachment[] {
    return attachments.map((a) => ({
      id: a.id,
      name: a.name,
      mimeType: a.mimeType,
      size: a.size,
      url: this.signer.sign(pathOf(a.url), { ttlSeconds: opts.ttlSeconds ?? RUN_ATTACHMENT_URL_TTL_S }).url,
      sha256: a.sha256 ?? null,
    }));
  }
}

function pathOf(url: string): string {
  const i = url.indexOf('?');
  return i >= 0 ? url.slice(0, i) : url;
}
