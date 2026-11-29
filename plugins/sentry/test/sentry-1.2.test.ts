import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readVerifiedManifest } from '@hive/plugin-sdk/node';

describe('sentry 1.2.0', () => {
  it('ships a valid manifest', async () => {
    const { manifest } = await readVerifiedManifest(join(import.meta.dirname, '../1.2.0'));
    expect(manifest).toMatchObject({ kind: 'app', slug: 'sentry', version: '1.2.0' });
  });
});
