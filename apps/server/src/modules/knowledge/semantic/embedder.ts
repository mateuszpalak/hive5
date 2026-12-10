import { Worker } from 'node:worker_threads';
import { EMBEDDING_DIMENSIONS, embeddingInput } from '@hive/contracts';

export interface EmbeddingBackend {
  readonly model: string;
  readonly dimensions: number;
  readonly defaultMinSimilarity: number;
  load(): Promise<void>;
  embed(texts: string[]): Promise<Float32Array[]>;
  close(): Promise<void>;
}

export type EmbeddingBackendFactory = () => EmbeddingBackend;

export class ModelUnavailableError extends Error {
  override name = 'ModelUnavailableError';
}

export const E5_MIN_SIMILARITY = 0.76;

export interface WorkerBackendOptions {
  model: string;
  cacheDir: string;
  dtype: string;
  allowRemote: boolean;
  threads?: number;
  dimensions?: number;
  defaultMinSimilarity?: number;
  loadTimeoutMs?: number;
  embedTimeoutMs?: number;
  closeTimeoutMs?: number;
}

type WorkerReply =
  { type: 'ready'; dimensions: number } | { type: 'load-error'; message: string } | { type: 'result'; id: number; dims: number[]; data: Float32Array } | { type: 'error'; id: number; message: string };

export function createWorkerBackend(opts: WorkerBackendOptions): EmbeddingBackend {
  const dimensions = opts.dimensions ?? EMBEDDING_DIMENSIONS;
  let worker: Worker | null = null;
  let loading: Promise<void> | null = null;
  let loaded = false;
  let nextId = 1;
  const pending = new Map<number, { resolve: (v: Float32Array[]) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  function failAll(err: Error) {
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.reject(err);
      pending.delete(id);
    }
  }

  function spawn(): Worker {
    const w = new Worker(new URL('./embed-worker.ts', import.meta.url), {
      workerData: { model: opts.model, cacheDir: opts.cacheDir, dtype: opts.dtype, allowRemote: opts.allowRemote, threads: opts.threads ?? 2 },
    });
    w.unref();
    w.on('message', (msg: WorkerReply) => {
      if (msg.type !== 'result' && msg.type !== 'error') return;
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.type === 'error') return p.reject(new Error(msg.message));
      const dim = msg.dims[msg.dims.length - 1] ?? 0;
      const rows = msg.dims.length > 1 ? (msg.dims[0] ?? 0) : 1;
      const out: Float32Array[] = [];
      for (let i = 0; i < rows; i++) out.push(msg.data.slice(i * dim, (i + 1) * dim));
      p.resolve(out);
    });
    const onGone = (err: Error) => {
      if (worker === w) {
        worker = null;
        loading = null;
      }
      failAll(err);
    };
    w.on('error', (err) => onGone(new ModelUnavailableError(err instanceof Error ? err.message : String(err))));
    w.on('exit', (code) => onGone(new ModelUnavailableError(`The model process exited (code ${code})`)));
    return w;
  }

  async function terminate() {
    const w = worker;
    worker = null;
    loading = null;
    loaded = false;
    if (w) await w.terminate().catch(() => undefined);
  }

  return {
    model: opts.model,
    dimensions,
    defaultMinSimilarity: opts.defaultMinSimilarity ?? E5_MIN_SIMILARITY,
    load() {
      if (loading) return loading;
      const w = (worker ??= spawn());
      loaded = false;
      loading = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => {
            w.off('message', onMessage);
            reject(new Error('Loading the model timed out'));
            void terminate();
          },
          opts.loadTimeoutMs ?? 15 * 60_000,
        );
        function onMessage(msg: WorkerReply) {
          if (msg.type !== 'ready' && msg.type !== 'load-error') return;
          clearTimeout(timer);
          w.off('message', onMessage);
          if (msg.type === 'load-error') {
            reject(new Error(msg.message));
            void terminate();
          } else if (msg.dimensions !== dimensions) {
            reject(new Error(`Model ${opts.model} returns vectors of dimension ${msg.dimensions}, expected ${dimensions}`));
            void terminate();
          } else {
            loaded = true;
            resolve();
          }
        }
        w.on('message', onMessage);
        w.once('exit', () => {
          clearTimeout(timer);
          loaded = false;
          reject(new Error('The model process exited while loading'));
        });
        w.postMessage({ type: 'load' });
      });
      loading.catch(() => undefined);
      return loading;
    },
    async embed(texts) {
      if (texts.length === 0) return [];
      await this.load();
      const w = worker;
      if (!w) throw new ModelUnavailableError('The model is not loaded');
      const id = nextId++;
      return new Promise<Float32Array[]>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Computing the vectors timed out'));
        }, opts.embedTimeoutMs ?? 120_000);
        pending.set(id, { resolve, reject, timer });
        w.postMessage({ type: 'embed', id, texts });
      });
    },
    async close() {
      const deadline = Date.now() + (opts.closeTimeoutMs ?? 60_000);
      while ((loading && !loaded) || pending.size > 0) {
        if (Date.now() > deadline) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      failAll(new ModelUnavailableError('The model was closed'));
      await terminate();
    },
  };
}

export type EmbedderState = 'idle' | 'loading' | 'ready' | 'error' | 'closed';

export interface EmbedderOptions {
  batchSize?: number;
  queryCacheSize?: number;
  retryMs?: number;
  maxRetryMs?: number;
  now?: () => number;
}

interface Job {
  texts: string[];
  priority: 0 | 1;
  resolve: (v: Float32Array[]) => void;
  reject: (e: Error) => void;
}

export class Embedder {
  readonly backend: EmbeddingBackend;
  private stateValue: EmbedderState = 'idle';
  private lastErrorValue: string | null = null;
  private retryAt = 0;
  private retryDelay: number;
  private loadPromise: Promise<boolean> | null = null;
  private readonly queue: Job[] = [];
  private running = false;
  private readonly cache = new Map<string, Float32Array>();
  private readonly opts: Required<EmbedderOptions>;

  constructor(backend: EmbeddingBackend, opts: EmbedderOptions = {}) {
    this.backend = backend;
    this.opts = {
      batchSize: opts.batchSize ?? 8,
      queryCacheSize: opts.queryCacheSize ?? 256,
      retryMs: opts.retryMs ?? 30_000,
      maxRetryMs: opts.maxRetryMs ?? 30 * 60_000,
      now: opts.now ?? Date.now,
    };
    this.retryDelay = this.opts.retryMs;
  }

  get state(): EmbedderState {
    return this.stateValue;
  }
  get ready(): boolean {
    return this.stateValue === 'ready';
  }
  get lastError(): string | null {
    return this.lastErrorValue;
  }
  get model(): string {
    return this.backend.model;
  }
  get dimensions(): number {
    return this.backend.dimensions;
  }
  get defaultMinSimilarity(): number {
    return this.backend.defaultMinSimilarity;
  }
  get pending(): number {
    return this.queue.reduce((n, j) => n + j.texts.length, 0);
  }

  ensureLoaded(force = false): Promise<boolean> {
    if (this.stateValue === 'ready') return Promise.resolve(true);
    if (this.stateValue === 'closed') return Promise.resolve(false);
    if (this.loadPromise) return this.loadPromise;
    if (!force && this.stateValue === 'error' && this.opts.now() < this.retryAt) return Promise.resolve(false);
    this.stateValue = 'loading';
    this.loadPromise = this.backend
      .load()
      .then(() => {
        if (this.stateValue === 'closed') return false;
        this.stateValue = 'ready';
        this.lastErrorValue = null;
        this.retryDelay = this.opts.retryMs;
        return true;
      })
      .catch((err: unknown) => {
        if (this.stateValue === 'closed') return false;
        this.markFailed(err);
        return false;
      })
      .finally(() => {
        this.loadPromise = null;
      });
    return this.loadPromise;
  }

  private markFailed(err: unknown) {
    this.stateValue = 'error';
    this.lastErrorValue = err instanceof Error ? err.message : String(err);
    this.retryAt = this.opts.now() + this.retryDelay;
    this.retryDelay = Math.min(this.opts.maxRetryMs, this.retryDelay * 2);
  }

  async embedQuery(text: string, timeoutMs = 5_000): Promise<Float32Array | null> {
    const input = embeddingInput('query', text);
    const hit = this.cache.get(input);
    if (hit) {
      this.cache.delete(input);
      this.cache.set(input, hit);
      return hit;
    }
    if (!this.ready) {
      void this.ensureLoaded();
      return null;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      const vec = await Promise.race([
        this.enqueue([input], 0).then((v) => v[0] ?? null),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), timeoutMs);
        }),
      ]);
      if (vec) {
        this.cache.set(input, vec);
        if (this.cache.size > this.opts.queryCacheSize) this.cache.delete(this.cache.keys().next().value!);
      }
      return vec;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async embedPassages(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    if (!(await this.ensureLoaded())) throw new Error(this.lastErrorValue ?? 'Model unavailable');
    const inputs = texts.map((t) => embeddingInput('passage', t));
    const out: Float32Array[] = [];
    for (let i = 0; i < inputs.length; i += this.opts.batchSize) {
      out.push(...(await this.enqueue(inputs.slice(i, i + this.opts.batchSize), 1)));
    }
    return out;
  }

  private enqueue(texts: string[], priority: 0 | 1): Promise<Float32Array[]> {
    if (this.stateValue === 'closed') return Promise.reject(new ModelUnavailableError('The model was closed'));
    return new Promise((resolve, reject) => {
      const job: Job = { texts, priority, resolve, reject };
      const at = priority === 0 ? this.queue.findIndex((j) => j.priority > 0) : -1;
      if (at >= 0) this.queue.splice(at, 0, job);
      else this.queue.push(job);
      void this.drain();
    });
  }

  private async drain() {
    if (this.running) return;
    this.running = true;
    try {
      for (let job = this.queue.shift(); job; job = this.queue.shift()) {
        try {
          const vectors = await this.backend.embed(job.texts);
          if (vectors.length !== job.texts.length) throw new Error('The model returned an incomplete result');
          job.resolve(vectors);
        } catch (err) {
          const e = err instanceof Error ? err : new Error(String(err));
          job.reject(e);
          if (e instanceof ModelUnavailableError && this.stateValue !== 'closed') this.markFailed(e);
        }
      }
    } finally {
      this.running = false;
    }
  }

  async close(): Promise<void> {
    this.stateValue = 'closed';
    for (const job of this.queue.splice(0)) job.reject(new ModelUnavailableError('The model was closed'));
    await this.backend.close();
  }
}

export function toSqlVector(vec: ArrayLike<number>): string {
  let s = '[';
  for (let i = 0; i < vec.length; i++) {
    if (i) s += ',';
    const v = vec[i]!;
    s += Number.isFinite(v) ? String(Math.fround(v)) : '0';
  }
  return `${s}]`;
}
