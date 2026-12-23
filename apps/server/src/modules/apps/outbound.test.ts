import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

let internal: Server;
let requests: string[];
let baseUrl: string;

beforeAll(async () => {
  requests = [];
  internal = createServer((req, res) => {
    requests.push(req.headers.authorization ?? '');
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ slug: 'acme', name: 'Internal' }));
  });
  await new Promise<void>((resolve) => internal.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(internal.address() as AddressInfo).port}`;
});
afterAll(() => void internal.close());

async function testSentry(env: Record<string, string>) {
  const t: TestApp = await createTestApp({ modules: ['apps'], guardedOutboundFetch: true, env });
  try {
    const { user } = await t.login('ala@example.com', 'Ala');
    const orgId = (await t.identity.listOrgs(user.id))[0]!.id;
    return await t.services.apps.test(orgId, 'sentry', { authToken: 'sntrys_x', org: 'acme', baseUrl });
  } finally {
    await t.close();
  }
}

describe('integration base URLs', () => {
  it('does not send the token to a private address and names the operator setting', async () => {
    const res = await testSentry({});
    expect(res.ok).toBe(false);
    expect(res.message).toContain('HIVE_INTEGRATIONS_ALLOWED_PRIVATE_HOSTS');
    expect(requests).toEqual([]);
  });

  it('reaches a self-hosted service the operator listed', async () => {
    expect(await testSentry({ HIVE_INTEGRATIONS_ALLOWED_PRIVATE_HOSTS: '127.0.0.1' })).toMatchObject({ ok: true });
    expect(requests).toEqual(['Bearer sntrys_x']);
  });
});
