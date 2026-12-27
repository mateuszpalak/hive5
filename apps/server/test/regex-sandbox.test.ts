import { expect, it } from 'vitest';
import { MAX_JOBS_PER_LANE, RegexSandbox } from '../src/core/regex-sandbox.ts';

const SLOW = '^(a+)+$';
const SLOW_INPUT = `${'a'.repeat(60)}!`;
const limits = { flags: 'i', matchMs: 100, totalMs: 60_000 } as const;

it('reports a match, a miss, an invalid pattern and a timeout, and keeps working after one', async () => {
  const match = new RegexSandbox().matcher({ lane: 'a', ...limits });
  expect(await match('^X', 'xyz')).toBe('match');
  expect(await match('^y', 'xyz')).toBe('no_match');
  expect(await match('(', 'xyz')).toBe('invalid');
  expect(await match(SLOW, SLOW_INPUT)).toBe('timeout');
  expect(await match('z$', 'xyz')).toBe('match');
});

it('a matcher stops at its total time without asking the worker again', async () => {
  const match = new RegexSandbox().matcher({ lane: 'a', ...limits, totalMs: 100 });
  expect(await match(SLOW, SLOW_INPUT)).toBe('timeout');
  const started = performance.now();
  expect(await match('^x', 'x')).toBe('timeout');
  expect(performance.now() - started).toBeLessThan(50);
});

it('slow patterns of one lane delay another lane by one job only, and a lane has a bounded queue', async () => {
  const sandbox = new RegexSandbox();
  const noisy = sandbox.matcher({ lane: 'noisy', ...limits });
  let noisyDone = 0;
  const slow = Array.from({ length: 5 }, () => noisy(SLOW, SLOW_INPUT).then(() => noisyDone++));
  expect(await sandbox.matcher({ lane: 'quiet', ...limits })('^x', 'x')).toBe('match');
  expect(noisyDone).toBeLessThanOrEqual(2);
  const burst = await Promise.all(Array.from({ length: MAX_JOBS_PER_LANE + 10 }, () => sandbox.matcher({ lane: 'burst', ...limits })('^x', 'x')));
  expect(burst.filter((outcome) => outcome === 'timeout')).toHaveLength(10);
  await Promise.all(slow);
});
