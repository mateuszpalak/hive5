import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers.ts';

describe('v3 groundwork', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ modules: ['canvas'] });
  });
  afterAll(() => t.close());

  it('registers the canvas module skeleton and the core features service', () => {
    expect(t.modules.names).toEqual(['canvas']);
    expect(t.services.has('features')).toBe(true);
    expect(t.services.features.list().map((f) => f.id)).toEqual(expect.arrayContaining(['inbox', 'channel-canvas']));
  });
});
