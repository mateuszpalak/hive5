export interface KeyedLock<K = string> {
  run<T>(key: K, fn: () => Promise<T>): Promise<T>;
  readonly size: number;
  pending(): Promise<void>[];
}

export function createKeyedLock<K = string>(): KeyedLock<K> {
  const tails = new Map<K, Promise<void>>();
  return {
    run<T>(key: K, fn: () => Promise<T>): Promise<T> {
      const next = (tails.get(key) ?? Promise.resolve()).then(fn);
      const settled = next.then(
        () => {},
        () => {},
      );
      tails.set(key, settled);
      void settled.then(() => {
        if (tails.get(key) === settled) tails.delete(key);
      });
      return next;
    },
    get size() {
      return tails.size;
    },
    pending() {
      return [...tails.values()];
    },
  };
}
