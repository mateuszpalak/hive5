import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readVerifiedManifest } from '@hive/plugin-sdk/node';
import { parseMapping } from '../1.4.0/mapping.ts';
import { linearSettingsFields } from '../1.4.0/settings.ts';

describe('linear 1.4.0 (PLQ-474: English texts)', () => {
  it('ships a valid manifest whose settings match the plugin fields', async () => {
    const { manifest } = await readVerifiedManifest(join(import.meta.dirname, '../1.4.0'));
    expect(manifest).toMatchObject({ kind: 'app', slug: 'linear', version: '1.4.0' });
    const labels = (manifest as { app?: { settings?: { label: string }[] } }).app?.settings?.map((s) => s.label);
    expect(labels).toEqual(linearSettingsFields.map((f) => f.label));
    expect(labels).toContain('Default Hive5 project');
  });

  it('still accepts the older etykieta: prefix next to label:', () => {
    expect(parseMapping('etykieta:Payments => platform, label: Bugs => web')).toEqual([
      { from: 'Payments', to: 'platform', label: true },
      { from: 'Bugs', to: 'web', label: true },
    ]);
  });
});
