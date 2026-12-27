import { describe, expect, it } from 'vitest';
import { DEFAULT_PROVIDER, providerLabel } from './providers.ts';

describe('provider labels (PLQ-819)', () => {
  it('names the known providers and shows an unknown one by its id', () => {
    expect(providerLabel('claude')).toBe('Claude');
    expect(providerLabel('codex')).toBe('Codex');
    expect(providerLabel('gemini')).toBe('gemini');
    expect(providerLabel('constructor')).toBe('constructor');
  });

  it('a missing provider is the default one', () => {
    for (const missing of [null, undefined, '']) expect(providerLabel(missing)).toBe(providerLabel(DEFAULT_PROVIDER));
  });
});
