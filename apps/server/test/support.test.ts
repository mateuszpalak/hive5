import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverHealthSchema } from '@hive/contracts';
import { createTestApp, type TestApp } from './helpers.ts';

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp({ env: { HIVE_SUPPORT_URL: 'https://support.example.test/hive', HIVE_SUPPORT_EMAIL: 'pomoc@example.test' } });
});

afterAll(async () => {
  await t?.close();
});

describe('support contact in /api/health (PLQ-466)', () => {
  it('announces the configured contact without a session', async () => {
    const res = await t.app.inject({ url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(serverHealthSchema.parse(res.json()).support).toEqual({ url: 'https://support.example.test/hive', email: 'pomoc@example.test' });
  });
});
