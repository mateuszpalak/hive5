import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthTokenResponse, Id } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { cheapestModel } from '../quick-judge.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/** Idea F3: the chat router's one small scoring call, paid by the message author. */

describe('cheapestModel', () => {
  it('prefers Haiku, then a small/fast model, else the provider default', () => {
    expect(
      cheapestModel([
        { id: 'sonnet', label: 'Sonnet' },
        { id: 'haiku', label: 'Claude Haiku (szybki)' },
      ]),
    ).toBe('haiku');
    expect(
      cheapestModel([
        { id: 'big', label: 'Big' },
        { id: 'gpt-mini', label: 'Mini' },
      ]),
    ).toBe('gpt-mini');
    expect(cheapestModel([{ id: 'sonnet', label: 'Sonnet' }])).toBeUndefined();
  });
});

let t: TestApp;
let pluginsDir: string;
let ala: AuthTokenResponse;
let orgId: Id;

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  ala = await t.login('ala@judge.test', 'Ala');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('quickJudge', () => {
  const judge = (prompt = 'oceń') => t.services.optional('agents')!.quickJudge!({ orgId, payerUserId: ala.user.id, system: 'Router', prompt });

  it('runs one tool-less turn on the payer account', async () => {
    const state = fakeState();
    state.connected = true;
    const before = state.sessions.length;
    const res = await judge('{"x":1}');
    expect(res).toEqual({ ok: true, text: 'Cześć! {"x":1}', model: null });
    const session = state.sessions[before]!;
    expect(session.tools).toEqual([]);
    expect(session.maxTurns).toBe(1);
    expect(session.systemPrompt).toBe('Router');
    expect(session.configDir).toContain(ala.user.id);
  });

  it('no account or an exhausted limit: nothing runs', async () => {
    const state = fakeState();
    state.connected = false;
    const before = state.sessions.length;
    expect(await judge()).toEqual({ ok: false, reason: 'no_account' });
    state.connected = true;
    await t.services.optional('providers')!.recordLimits(ala.user.id, 'claude', {
      provider: 'claude',
      windows: [{ id: 'five_hour', label: '5 godzin', usedPercent: 100, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }],
      fetchedAt: new Date().toISOString(),
      stale: false,
    });
    expect(await judge()).toEqual({ ok: false, reason: 'limit' });
    expect(state.sessions.length).toBe(before);
  });
});
