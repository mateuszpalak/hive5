import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isApiErrorCode } from '@hive/contracts';
import { providerError } from '../providers.ts';

const PLUGINS = resolve(import.meta.dirname, '../../../../../../plugins');

/** the `LoginError('<code>', …)` codes in the released versions of the provider plugins */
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
    const err = providerError(Object.assign(new Error('Logowanie wygasło'), { name: 'LoginError', code: 'no_login' }));
    expect(err.code).toBe('provider_no_login');
    expect(err.message).toBe('Logowanie wygasło');
    expect(providerError(Object.assign(new Error('x'), { code: 'something_new' })).code).toBe('provider_error');
  });
});
