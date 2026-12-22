import { Writable } from 'node:stream';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createTestApp } from './helpers.ts';

async function startupWarnings(value: string): Promise<string[]> {
  const lines: string[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, next) {
      lines.push(...chunk.toString().split('\n').filter(Boolean));
      next();
    },
  });
  const t = await createTestApp({ modules: ['agents'], env: { HIVE_LEGACY_SERVER_RUNTIME: value }, log: pino({ level: 'warn' }, sink) });
  const health = await t.app.inject({ method: 'GET', url: '/api/health' });
  await t.close();
  expect(health.statusCode).toBe(200);
  return lines.filter((line) => line.includes('HIVE_LEGACY_SERVER_RUNTIME'));
}

describe('HIVE_LEGACY_SERVER_RUNTIME after the removal (D146)', () => {
  it('is reported once at startup and the server starts', async () => {
    const warnings = await startupWarnings('1');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('no longer has an effect');
  });

  it.each(['', '0'])('says nothing for %j', async (value) => {
    expect(await startupWarnings(value)).toEqual([]);
  });
});
