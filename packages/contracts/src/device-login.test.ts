import { describe, expect, it } from 'vitest';
import { isDeviceProviderLoginUrl, normalizeDeviceLoginCode, runnerClientMessageSchema } from './index.ts';

/** PLQ-589 (D64 f1 4a): the sign-in URL a device hands out and the code the person pastes back. */
describe('device provider login', () => {
  it('opens only https pages of Claude, without credentials', () => {
    for (const ok of [
      'https://claude.ai/oauth/authorize?code=true&state=s',
      'https://claude.com/cai/oauth/authorize?x=1',
      'https://platform.claude.com/oauth/code',
      'https://console.anthropic.com/oauth',
    ]) {
      expect(isDeviceProviderLoginUrl('claude', ok), ok).toBe(true);
    }
    for (const bad of [
      'http://claude.ai/oauth',
      'https://evil.example/claude.ai',
      'https://claude.ai.evil.example/',
      'https://notclaude.ai/',
      'https://u:p@claude.ai/',
      'https://claude.ai:8443/',
      'javascript:alert(1)',
      'not a url',
      `https://claude.ai/${'a'.repeat(5000)}`,
    ]) {
      expect(isDeviceProviderLoginUrl('claude', bad), bad).toBe(false);
    }
  });

  it('normalizes the pasted code like the device does', () => {
    expect(normalizeDeviceLoginCode('  abc#def \n')).toBe('abc#def');
    expect(normalizeDeviceLoginCode('https://platform.claude.com/oauth/code/callback?code=XYZ&state=ST')).toBe('XYZ#ST');
    expect(normalizeDeviceLoginCode('   ')).toBeNull();
    expect(normalizeDeviceLoginCode('a'.repeat(3000))).toBeNull();
    expect(normalizeDeviceLoginCode('ab\u0007c')).toBeNull();
  });

  it('takes the device messages, tolerant of codes a newer device may add', () => {
    expect(runnerClientMessageSchema.parse({ t: 'provider.login.url', loginId: 'l1', url: 'https://claude.ai/x', expiresAt: '2030-01-01T00:00:00.000Z' }).t).toBe('provider.login.url');
    expect(runnerClientMessageSchema.parse({ t: 'provider.login.done', loginId: 'l1', ok: false, code: 'something_new', error: 'x' }).t).toBe('provider.login.done');
    expect(() => runnerClientMessageSchema.parse({ t: 'provider.login.done', loginId: '', ok: true })).toThrow();
  });
});
