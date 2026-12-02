import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EGRESS_DEFAULT_ALLOWLIST, parseEgressEntry } from '@hive/contracts';

/** PLQ-555: the default list Settings shows is the one the daemon adds (`includeDefaults`). */
describe('EGRESS_DEFAULT_ALLOWLIST', () => {
  it('keeps the default list equal to the daemon (crates/hive5-core/src/egress/mod.rs)', () => {
    const rust = readFileSync(new URL('../../../crates/hive5-core/src/egress/mod.rs', import.meta.url), 'utf8');
    const block = /pub const DEFAULT_ALLOWLIST: &\[&str\] = &\[([\s\S]*?)\];/.exec(rust)?.[1] ?? '';
    const entries = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(entries.length).toBeGreaterThan(10);
    expect([...EGRESS_DEFAULT_ALLOWLIST]).toEqual(entries);
    for (const e of EGRESS_DEFAULT_ALLOWLIST) expect(parseEgressEntry(e)).toEqual({ ok: true, entry: e });
  });
});
