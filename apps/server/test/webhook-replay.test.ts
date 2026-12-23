import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id } from '@hive/contracts';
import { DUPLICATE_DELIVERY, oncePerDelivery } from '../src/core/webhook-replay.ts';
import { createTestApp, type TestApp } from './helpers.ts';

describe('signed webhooks are processed once', () => {
  let t: TestApp;
  let orgId: Id;
  let otherOrgId: Id;
  let processed = 0;
  const process = async () => ++processed;

  beforeAll(async () => {
    t = await createTestApp({ modules: ['apps'] });
    const orgs = await t.db<{ id: Id }[]>`INSERT INTO orgs (name, slug) VALUES ('One', 'one-hook'), ('Two', 'two-hook') RETURNING id`;
    orgId = orgs[0]!.id;
    otherOrgId = orgs[1]!.id;
  });
  afterAll(() => t.close());

  it('refuses the same body again for the same app and organization only', async () => {
    const delivery = { orgId, app: 'github', rawBody: '{"action":"opened"}' };
    expect(await oncePerDelivery(t.db, delivery, process)).toBe(1);
    expect(await oncePerDelivery(t.db, delivery, process)).toBe(DUPLICATE_DELIVERY);
    expect(await oncePerDelivery(t.db, { ...delivery, orgId: otherOrgId }, process)).toBe(2);
    expect(await oncePerDelivery(t.db, { ...delivery, rawBody: '{"action":"closed"}' }, process)).toBe(3);
  });

  it('processes one of two deliveries that arrive together', async () => {
    const delivery = { orgId, app: 'linear', rawBody: '{"parallel":true}' };
    const results = await Promise.all([oncePerDelivery(t.db, delivery, process), oncePerDelivery(t.db, delivery, process)]);
    expect(results.filter((r) => r === DUPLICATE_DELIVERY)).toHaveLength(1);
  });

  it('lets the sender retry a delivery that failed', async () => {
    const delivery = { orgId, app: 'sentry', rawBody: '{"retry":true}' };
    const failing = async () => {
      throw new Error('database down');
    };
    await expect(oncePerDelivery(t.db, delivery, failing)).rejects.toThrow('database down');
    expect(await oncePerDelivery(t.db, delivery, process)).not.toBe(DUPLICATE_DELIVERY);
  });

  it('does not touch apps whose bodies may repeat', async () => {
    const delivery = { orgId, app: 'custom-app', rawBody: '{"status":"ok"}' };
    await oncePerDelivery(t.db, delivery, process);
    expect(await oncePerDelivery(t.db, delivery, process)).not.toBe(DUPLICATE_DELIVERY);
  });

  it('asks for ?org= when the server has more than one organization', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/plugins/github/webhook', headers: { 'content-type': 'application/json' }, payload: '{}' });
    expect(res.statusCode).toBe(401);
    expect(res.body).toContain('?org=');
  });
});
