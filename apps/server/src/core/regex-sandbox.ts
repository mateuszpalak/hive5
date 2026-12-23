import { Worker } from 'node:worker_threads';

export type RegexOutcome = 'match' | 'no_match' | 'invalid' | 'timeout';
export type RegexMatcher = (pattern: string, input: string) => Promise<RegexOutcome>;

export interface RegexMatcherOptions {
  lane: string;
  flags: 'i' | 'iu';
  matchMs: number;
  totalMs: number;
}

interface RegexResult {
  outcome: RegexOutcome;
  ms: number;
}

interface RegexJob {
  pattern: string;
  flags: string;
  input: string;
  limitMs: number;
  settle(result: RegexResult): void;
}

export const MAX_JOBS_PER_LANE = 200;

const WORKER_SOURCE = `
const { parentPort } = require('node:worker_threads');
const cache = new Map();
parentPort.on('message', ({ pattern, flags, input }) => {
  let outcome = 'invalid';
  try {
    const key = flags + ':' + pattern;
    let re = cache.get(key);
    if (!re) {
      re = new RegExp(pattern, flags);
      if (cache.size > 500) cache.clear();
      cache.set(key, re);
    }
    outcome = re.test(input) ? 'match' : 'no_match';
  } catch {}
  parentPort.postMessage(outcome);
});
`;

export class RegexSandbox {
  #worker: Worker | null = null;
  #online = false;
  #current: RegexJob | null = null;
  #startedAt = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #lanes = new Map<string, RegexJob[]>();

  matcher(opts: RegexMatcherOptions): RegexMatcher {
    let leftMs = opts.totalMs;
    return async (pattern, input) => {
      if (leftMs <= 0) return 'timeout';
      const { outcome, ms } = await this.#enqueue(opts.lane, { pattern, input, flags: opts.flags, limitMs: Math.min(opts.matchMs, leftMs) });
      leftMs -= ms;
      return outcome;
    };
  }

  #enqueue(lane: string, job: Omit<RegexJob, 'settle'>): Promise<RegexResult> {
    const jobs = this.#lanes.get(lane) ?? [];
    if (jobs.length >= MAX_JOBS_PER_LANE) return Promise.resolve({ outcome: 'timeout', ms: 0 });
    return new Promise((settle) => {
      jobs.push({ ...job, settle });
      this.#lanes.set(lane, jobs);
      this.#next();
    });
  }

  #takeFromNextLane(): RegexJob | null {
    const [entry] = this.#lanes;
    if (!entry) return null;
    const [lane, jobs] = entry;
    const job = jobs.shift() ?? null;
    this.#lanes.delete(lane);
    if (jobs.length) this.#lanes.set(lane, jobs);
    return job;
  }

  #next(): void {
    if (this.#current) return;
    this.#current = this.#takeFromNextLane();
    if (!this.#current) return;
    if (!this.#worker) this.#spawn();
    else if (this.#online) this.#dispatch(this.#worker, this.#current);
  }

  #spawn(): void {
    const worker = new Worker(WORKER_SOURCE, { eval: true, resourceLimits: { maxOldGenerationSizeMb: 64 } });
    this.#worker = worker;
    this.#online = false;
    worker.unref();
    worker.once('online', () => {
      if (this.#worker !== worker) return;
      this.#online = true;
      if (this.#current) this.#dispatch(worker, this.#current);
    });
    worker.on('message', (outcome: RegexOutcome) => {
      if (this.#worker === worker) this.#finish(outcome);
    });
    const lost = () => {
      if (this.#worker === worker) this.#abandon();
    };
    worker.on('error', lost);
    worker.on('exit', lost);
  }

  #dispatch(worker: Worker, job: RegexJob): void {
    this.#startedAt = performance.now();
    this.#timer = setTimeout(() => {
      setImmediate(() => {
        if (this.#current === job) this.#abandon();
      });
    }, job.limitMs);
    worker.postMessage({ pattern: job.pattern, flags: job.flags, input: job.input });
  }

  #abandon(): void {
    const worker = this.#worker;
    this.#worker = null;
    this.#online = false;
    void worker?.terminate().catch(() => {});
    this.#finish('timeout');
  }

  #finish(outcome: RegexOutcome): void {
    clearTimeout(this.#timer);
    const job = this.#current;
    this.#current = null;
    const ms = performance.now() - this.#startedAt;
    job?.settle({ outcome, ms: outcome === 'timeout' ? Math.max(ms, job.limitMs) : ms });
    this.#next();
  }
}

export const regexSandbox = new RegexSandbox();
