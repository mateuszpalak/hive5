export interface WorkerLoop {
  run(): Promise<void>;
  wake(): void;
}

export function createWorkerLoop(opts: { pollMs: number; stopped: () => boolean; step: () => Promise<boolean> }): WorkerLoop {
  let wakeSleep: (() => void) | null = null;

  async function sleep(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((resolve) => {
      wakeSleep = resolve;
      timer = setTimeout(resolve, opts.pollMs);
      timer.unref?.();
    });
    wakeSleep = null;
    clearTimeout(timer);
  }

  async function run(): Promise<void> {
    while (!opts.stopped()) {
      const busy = await opts.step();
      if (opts.stopped()) break;
      if (busy) {
        await new Promise((r) => setImmediate(r));
        continue;
      }
      await sleep();
    }
  }

  return {
    run,
    wake: () => wakeSleep?.(),
  };
}
