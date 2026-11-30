import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readVerifiedManifest } from '@hive/plugin-sdk/node';
import { readAccountStatus } from '../1.1.0/credentials.ts';
import { applyRateLimitInfo, LimitsUnavailableError, normalizeUsage, UsageGate, USAGE_READ_INTERVAL_MS, USAGE_RETRY_MS } from '../1.1.0/limits.ts';
import { claudeEnv, stripTerminalCodes } from '../1.1.0/cli.ts';
import { decidePermission, describeToolCall } from '../1.1.0/permissions.ts';

describe('usage normalisation', () => {
  it('keeps the known windows with percentages and ISO resets', () => {
    const windows = normalizeUsage({
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 42.345, resets_at: '2026-11-26T05:00:00+00:00' },
        seven_day: { utilization: 130, resets_at: null },
        seven_day_opus: null,
        seven_day_sonnet: { utilization: null, resets_at: 'bogus' },
        seven_day_oauth_apps: { utilization: 1, resets_at: null },
      },
    });
    expect(windows).toEqual([
      { id: 'five_hour', label: 'Sesja (5 godzin)', usedPercent: 42.3, resetsAt: '2026-11-26T05:00:00.000Z' },
      { id: 'seven_day', label: 'Tydzień (wszystkie modele)', usedPercent: 100, resetsAt: null },
      // the published 1.1.0 label keeps its em dash; escaped so scripts/check-em-dash.ts passes
      { id: 'seven_day_sonnet', label: 'Tydzień \u2014 Sonnet', usedPercent: null, resetsAt: null },
    ]);
    expect(normalizeUsage({ rate_limits_available: false, rate_limits: null })).toEqual([]);
    expect(normalizeUsage(null)).toEqual([]);
  });

  it('merges pushed rate-limit events (fraction + epoch seconds)', () => {
    const merged = applyRateLimitInfo([], { rateLimitType: 'seven_day', utilization: 0.5, resetsAt: 1_800_000_000 });
    expect(merged).toEqual([{ id: 'seven_day', label: 'Tydzień (wszystkie modele)', usedPercent: 50, resetsAt: new Date(1_800_000_000_000).toISOString() }]);
    const again = applyRateLimitInfo(merged!, { rateLimitType: 'five_hour', status: 'rejected' });
    expect(again!.map((w) => [w.id, w.usedPercent])).toEqual([
      ['five_hour', 100],
      ['seven_day', 50],
    ]);
    expect(applyRateLimitInfo(merged!, { rateLimitType: 'seven_day', utilization: 0.5, resetsAt: 1_800_000_000 })).toBeNull();
    expect(applyRateLimitInfo(merged!, { rateLimitType: 'overage', utilization: 0.1 })).toBeNull();
  });
});

describe('UsageGate', () => {
  it('caches for 4 minutes, honours force, and backs off on failures', async () => {
    let now = 1_000_000;
    const gate = new UsageGate({ now: () => now });
    let calls = 0;
    let fail = false;
    const read = async () => {
      calls += 1;
      if (fail) throw new Error('boom');
      return [{ id: 'five_hour', label: 'x', usedPercent: calls, resetsAt: null }];
    };
    expect((await gate.get('u', read)).windows[0]!.usedPercent).toBe(1);
    expect((await gate.get('u', read)).windows[0]!.usedPercent).toBe(1);
    expect(calls).toBe(1);
    now += USAGE_READ_INTERVAL_MS + 1;
    expect((await gate.get('u', read)).windows[0]!.usedPercent).toBe(2);
    expect((await gate.get('u', read, { force: true })).windows[0]!.usedPercent).toBe(3);

    fail = true;
    const stale = await gate.get('u', read, { force: true });
    expect(stale).toMatchObject({ stale: true });
    expect(calls).toBe(4);
    // within backoff no new read happens, even when forced
    now += USAGE_RETRY_MS - 1;
    await gate.get('u', read, { force: true });
    expect(calls).toBe(4);
    now += 2;
    fail = false;
    expect(await gate.get('u', read)).toMatchObject({ stale: false });
    expect(calls).toBe(5);
  });

  it('throws when nothing is cached and the read fails; dedupes concurrent reads', async () => {
    const gate = new UsageGate();
    await expect(gate.get('x', async () => Promise.reject(new Error('nope')))).rejects.toBeInstanceOf(LimitsUnavailableError);
    let calls = 0;
    const slow = () => new Promise<never[]>((r) => setTimeout(() => r((calls++, [])), 20));
    await Promise.all([gate.get('y', slow), gate.get('y', slow)]);
    expect(calls).toBe(1);
    gate.reset('y');
    expect(gate.peek('y')).toBeNull();
  });
});

describe('credentials', () => {
  it('reports connection state from the config dir', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hive-cred-'));
    try {
      expect(await readAccountStatus(dir)).toMatchObject({ connected: false });
      await writeFile(join(dir, '.credentials.json'), '{oops');
      expect((await readAccountStatus(dir)).error).toMatch(/uszkodzony/);
      await writeFile(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshToken: 'r', refreshTokenExpiresAt: 10, accessToken: 'a', expiresAt: 10 } }));
      expect(await readAccountStatus(dir, 100)).toMatchObject({ connected: false, error: expect.stringMatching(/wygasło/) });
      await writeFile(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshToken: 'r', subscriptionType: 'pro' } }));
      const s = await readAccountStatus(dir);
      expect(s).toMatchObject({ connected: true, account: { plan: 'Pro' } });
      expect(JSON.stringify(s)).not.toContain('"r"');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('cli helpers & permissions', () => {
  it('strips auth overrides and secrets from the child env', () => {
    const env = claudeEnv('/cfg', { FOO: 'bar', ANTHROPIC_API_KEY: 'nope' }, { PATH: '/bin', ANTHROPIC_API_KEY: 'k', SESSION_SECRET: 's', CLAUDECODE: '1' });
    expect(env).toMatchObject({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/cfg', FOO: 'bar' });
    expect(env['ANTHROPIC_API_KEY']).toBeUndefined();
    expect(env['SESSION_SECRET']).toBeUndefined();
    expect(env['CLAUDECODE']).toBeUndefined();
  });

  it('strips terminal codes', () => {
    expect(stripTerminalCodes('\x1b]8;;https://x\x07\x1b[94mhi\x1b[39m\r\n')).toBe(' hi\n\n');
  });

  it('decides tool permissions per mode', () => {
    const ro = new Set(['mcp__hive__search_knowledge']);
    expect(decidePermission('read_only', 'Read', ro)).toBe('allow');
    expect(decidePermission('read_only', 'Bash', ro)).toBe('deny');
    expect(decidePermission('read_only', 'mcp__hive__search_knowledge', ro)).toBe('allow');
    expect(decidePermission('ask_first', 'mcp__hive__create_task', ro)).toBe('ask');
    expect(decidePermission('ask_first', 'Edit', ro)).toBe('ask');
    expect(decidePermission('full', 'Bash', ro)).toBe('allow');
    expect(decidePermission('full', 'AskUserQuestion', ro)).toBe('deny');
    expect(describeToolCall('Bash', { command: 'ls -la' })).toBe('Uruchomienie polecenia: ls -la');
    expect(describeToolCall('mcp__hive__create_task', {})).toBe('Narzędzie create_task (hive)');
  });
});

describe('manifest', () => {
  it('is valid and its sha256 matches the content', async () => {
    const { manifest } = await readVerifiedManifest(join(import.meta.dirname, '../1.1.0'));
    expect(manifest).toMatchObject({ kind: 'provider', slug: 'claude', version: '1.1.0' });
  });
});
