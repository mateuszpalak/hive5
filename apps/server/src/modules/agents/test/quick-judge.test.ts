import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthTokenResponse, Id } from '@hive/contracts';
import { installFakeDevices } from '../../../../test/fake-device.ts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { cheapestModel } from '../quick-judge.ts';
import { writeFakePlugins } from '../../../../test/fake-provider.ts';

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
const judged: string[] = [];

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  installFakeDevices(t, {
    judge: async ({ prompt }) => {
      judged.push(prompt);
      return { ok: true, text: `judged: ${prompt}`, model: 'haiku', deviceId: 'd1' };
    },
  });
  ala = await t.login('ala@judge.test', 'Ala');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('quickJudge', () => {
  const judge = (prompt = 'judge') => t.services.optional('agents')!.quickJudge!({ orgId, payerUserId: ala.user.id, system: 'Router', prompt });

  it('an exhausted limit of the payer: nothing is sent to the device', async () => {
    expect(await judge('first')).toEqual({ ok: true, text: 'judged: first', model: 'haiku' });
    await t.services.optional('providers')!.recordLimits(ala.user.id, 'claude', {
      provider: 'claude',
      windows: [{ id: 'five_hour', label: '5 hours', usedPercent: 100, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }],
      fetchedAt: new Date().toISOString(),
      stale: false,
    });
    expect(await judge('second')).toEqual({ ok: false, reason: 'limit' });
    expect(judged).toEqual(['first']);
  });
});
