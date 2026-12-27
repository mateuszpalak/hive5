import type { Id } from '@hive/contracts';

export const AUDIENCE_TTL_MS = 5_000;

interface Entry {
  userIds: readonly Id[];
  expiresAt: number;
}

export class ChannelAudienceCache {
  readonly #entries = new Map<Id, Entry>();
  readonly #removals = new Set<Promise<unknown>>();
  readonly #load: (channelId: Id) => Promise<Id[]>;
  readonly #now: () => number;
  #version = 0;

  constructor(load: (channelId: Id) => Promise<Id[]>, now: () => number = () => performance.now()) {
    this.#load = load;
    this.#now = now;
  }

  async userIds(channelId: Id): Promise<Id[]> {
    for (;;) {
      while (this.#removals.size > 0) await Promise.allSettled([...this.#removals]);
      const startedAt = this.#now();
      const cached = this.#entries.get(channelId);
      if (cached && cached.expiresAt > startedAt) return [...cached.userIds];
      const version = this.#version;
      const userIds = await this.#load(channelId);
      if (version !== this.#version) continue;
      if (userIds.length > 0) this.#entries.set(channelId, { userIds, expiresAt: startedAt + AUDIENCE_TTL_MS });
      else this.#entries.delete(channelId);
      return [...userIds];
    }
  }

  invalidate(): void {
    this.#version++;
    this.#entries.clear();
  }

  async whileRemoving<T>(write: () => Promise<T>): Promise<T> {
    this.invalidate();
    const removal = write();
    this.#removals.add(removal);
    try {
      return await removal;
    } finally {
      this.#removals.delete(removal);
    }
  }
}
