import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isApiErrorCode } from '@hive/contracts';
import { ProviderError } from '@hive/plugin-sdk';
import { HttpError } from '../../../sdk.ts';
import { providerError } from '../providers.ts';

const PLUGINS = resolve(import.meta.dirname, '../../../../../../plugins');

async function loginErrorCodes(): Promise<{ plugin: string; code: string }[]> {
  const out: { plugin: string; code: string }[] = [];
  for (const slug of await readdir(PLUGINS)) {
    const versions = (await readdir(join(PLUGINS, slug), { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && /^\d+\.\d+\.\d+$/.test(d.name));
    for (const v of versions) {
      const dir = join(PLUGINS, slug, v.name);
      for (const file of (await readdir(dir)).filter((f) => f.endsWith('.ts'))) {
        const src = await readFile(join(dir, file), 'utf8');
        for (const m of src.matchAll(/new LoginError\('([a-z_]+)'/g)) out.push({ plugin: `${slug}@${v.name}`, code: m[1]! });
      }
    }
  }
  return out;
}

describe('provider errors on the wire (D24)', () => {
  it('every provider plugin login error code has its own API error code', async () => {
    const codes = await loginErrorCodes();
    expect(codes.some((c) => c.plugin.startsWith('codex@'))).toBe(true);
    const unknown = codes.filter((c) => !isApiErrorCode(`provider_${c.code}`)).map((c) => `${c.plugin}: ${c.code}`);
    expect(unknown).toEqual([]);
  });

  it('maps a plugin code to provider_<code> and keeps the message', () => {
    const err = providerError(new ProviderError('no_login', 'The login expired'));
    expect(err).toBeInstanceOf(HttpError);
    expect(err instanceof HttpError && err.code).toBe('provider_no_login');
    expect(err.message).toBe('The login expired');
    const limits = providerError(new ProviderError('limits_unavailable', 'later'));
    expect(limits instanceof HttpError && limits.status).toBe(503);
  });

  it('passes an unknown error through so it is logged as a 500', () => {
    const raw = Object.assign(new Error('relation "x" does not exist'), { code: '42P01' });
    expect(providerError(raw)).toBe(raw);
  });
});
