import type { PluginLogger } from '@hive/plugin-sdk';

export type FollowUpStep = (signal: AbortSignal) => Promise<'done' | 'again'>;

export interface FollowUpJob {
  key: string;
  log: PluginLogger;
  delaysMs: readonly number[];
  step: FollowUpStep;
}

const MAX_PARALLEL_STEPS = 4;
const MAX_OPEN_JOBS = 500;

export class FollowUps {
  readonly #open = new Map<string, { job: FollowUpJob; requestedAgain: boolean }>();
  readonly #running = new Set<Promise<void>>();
  readonly #abort = new AbortController();
  readonly #waiting: (() => void)[] = [];
  #steps = 0;

  request(job: FollowUpJob): void {
    if (this.#abort.signal.aborted) return;
    const open = this.#open.get(job.key);
    if (open) {
      open.job = job;
      open.requestedAgain = true;
      return;
    }
    if (this.#open.size >= MAX_OPEN_JOBS) {
      job.log.warn({ key: job.key }, 'too many open GitHub checks; this one is skipped');
      return;
    }
    const entry = { job, requestedAgain: false };
    this.#open.set(job.key, entry);
    const run = this.#run(entry).finally(() => {
      this.#open.delete(job.key);
      this.#running.delete(run);
    });
    this.#running.add(run);
  }

  async idle(): Promise<void> {
    while (this.#running.size > 0) await Promise.allSettled([...this.#running]);
  }

  stop(): void {
    this.#abort.abort(new Error('The GitHub app is stopping'));
  }

  async #run(entry: { job: FollowUpJob; requestedAgain: boolean }): Promise<void> {
    let attempt = 0;
    while (true) {
      const delay = entry.job.delaysMs[attempt++];
      if (delay === undefined) return;
      await this.#sleep(delay);
      if (this.#abort.signal.aborted) return;
      entry.requestedAgain = false;
      const result = await this.#step(entry.job);
      if (entry.requestedAgain) attempt = 0;
      else if (result === 'done') return;
    }
  }

  async #step(job: FollowUpJob): Promise<'done' | 'again'> {
    if (this.#steps >= MAX_PARALLEL_STEPS) await new Promise<void>((resolve) => this.#waiting.push(resolve));
    else this.#steps++;
    try {
      return await job.step(this.#abort.signal);
    } catch (err) {
      if (!this.#abort.signal.aborted) job.log.warn({ err, key: job.key }, 'reading the pull request state from GitHub failed');
      return 'again';
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#steps--;
    }
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.#abort.signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      timer.unref();
      this.#abort.signal.addEventListener('abort', finish, { once: true });
    });
  }
}
