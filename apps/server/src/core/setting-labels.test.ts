import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { settingLabels } from './setting-labels.ts';

const plugin = { settingsFields: [{ key: 'apiKey', label: 'API key', type: 'secret' as const, required: true }] };

describe('settingLabels (PLQ-990)', () => {
  it('names the fields as the form does, once each, never the text of the validator', () => {
    const parsed = z.object({ apiKey: z.string(), other: z.string() }).safeParse({});
    expect(settingLabels(plugin, parsed.error!)).toBe('API key, other');
    expect(settingLabels(plugin, { issues: [...parsed.error!.issues, ...parsed.error!.issues] })).toBe('API key, other');
  });

  it('keeps the message of a rule about the settings as a whole', () => {
    expect(settingLabels(plugin, { issues: [{ path: [], message: 'Enter a token or an app' }] })).toBe('Enter a token or an app');
  });
});
