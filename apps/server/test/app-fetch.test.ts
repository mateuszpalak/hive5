import { describe, expect, it } from 'vitest';
import { appFetch } from '../src/core/app-fetch.ts';

function capturingFetch() {
  const signals: AbortSignal[] = [];
  const impl: typeof fetch = async (_input, init) => {
    if (init?.signal) signals.push(init.signal);
    return new Response('ok');
  };
  return { signals, impl };
}

const aborted = (signal: AbortSignal) => new Promise<unknown>((resolve) => signal.addEventListener('abort', () => resolve(signal.reason), { once: true }));

describe('appFetch', () => {
  it('bounds every request, also one that passes its own longer-lived signal', async () => {
    const { signals, impl } = capturingFetch();
    const poll = new AbortController();
    await appFetch(impl, 20)('https://example.test/a', { signal: poll.signal });
    const reason = await aborted(signals[0]!);
    expect(reason).toMatchObject({ name: 'TimeoutError' });
    expect(poll.signal.aborted).toBe(false);
  });

  it('still follows the caller signal', async () => {
    const { signals, impl } = capturingFetch();
    const shutdown = new AbortController();
    await appFetch(impl, 60_000)('https://example.test/b', { signal: shutdown.signal });
    shutdown.abort(new Error('shutting down'));
    expect(signals[0]!.aborted).toBe(true);
  });
});
