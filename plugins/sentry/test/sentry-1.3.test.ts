import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readVerifiedManifest } from '@hive/plugin-sdk/node';
import { settingsFields } from '../1.3.0/index.ts';
import { formatExceptions, stacktraceText, type SentryEvent } from '../1.3.0/stacktrace.ts';

describe('sentry 1.3.0 (PLQ-474: English texts)', () => {
  it('ships a valid manifest with English settings labels', async () => {
    const { manifest } = await readVerifiedManifest(join(import.meta.dirname, '../1.3.0'));
    expect(manifest).toMatchObject({ kind: 'app', slug: 'sentry', version: '1.3.0' });
    expect(settingsFields.map((f) => f.label)).toEqual(['Auth token', 'Organization (slug)', 'Integration Client Secret', 'Sentry URL']);
  });

  it('describes the stack trace in English', () => {
    expect(stacktraceText([])).toBe('(no stack trace in the event)');
    const many: SentryEvent = {
      entries: [
        {
          type: 'exception',
          data: { values: [{ type: 'E', value: 'v', stacktrace: { frames: [...Array.from({ length: 50 }, (_, i) => ({ function: `lib${i}`, inApp: false })), { function: 'mine', inApp: true }] } }] },
        },
      ],
    };
    expect(stacktraceText(formatExceptions(many, 10))).toContain('… 41 frames omitted');
  });
});
