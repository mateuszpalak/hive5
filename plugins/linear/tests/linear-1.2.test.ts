import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readVerifiedManifest } from '@hive/plugin-sdk/node';
import { linearSettingsFields } from '../1.2.0/settings.ts';

describe('linear 1.2.0', () => {
  it('ships a valid manifest', async () => {
    const { manifest } = await readVerifiedManifest(join(import.meta.dirname, '../1.2.0'));
    expect(manifest).toMatchObject({ kind: 'app', slug: 'linear', version: '1.2.0' });
  });

  it('settings name the product Hive5', () => {
    const text = linearSettingsFields.map((f) => `${f.label} ${f.help ?? ''}`).join('\n');
    expect(text).toContain('Domyślny projekt Hive5');
    expect(text).toContain('<adres Hive5>');
    expect(text).not.toMatch(/\bHive\b(?!5)/);
  });
});
