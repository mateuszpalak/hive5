import { describe, expect, it } from 'vitest';
import type { IntegrationSummary } from '../types';
import { connectionErrors, connectionPatch, customUrl, isLocalAddress, repositoryBody, testHint, tokenPage, webhookPage } from './services';

const integration = (settings: Record<string, string> = {}, secrets: Record<string, boolean> = {}) => ({ settings, secrets }) as unknown as IntegrationSummary;
const draft = { token: '', org: '', url: 'https://api.github.com' };

describe('PLQ-949: what the wizard saves', () => {
  it('an empty token on a set-up integration is kept, on a new one it is missing', () => {
    expect(connectionErrors('github', integration({}, { token: true }), draft)).toEqual({});
    expect(connectionPatch('github', integration({}, { token: true }), draft)).toEqual({});
    expect(connectionErrors('github', integration(), draft)).toEqual({ token: 'token' });
  });

  it('a cleared custom address is saved and tested as the default one, not left at the old one', () => {
    expect(connectionPatch('github', integration({ apiUrl: 'https://git.example.com/api/v3' }), { ...draft, url: '' })).toEqual({ apiUrl: 'https://api.github.com' });
    expect(connectionPatch('github', integration({ apiUrl: 'https://git.example.com/api/v3' }), { ...draft, url: 'https://git.example.com/api/v3/' })).toEqual({});
  });

  it('Sentry needs an organization slug and an http address', () => {
    expect(connectionErrors('sentry', integration(), { token: 'x', org: 'My Company', url: 'sentry' })).toEqual({ org: 'orgFormat', url: 'url' });
    expect(connectionErrors('sentry', integration(), { token: 'x', org: ' ', url: '' })).toEqual({ org: 'org' });
  });

  it('a repository of an own GitHub server is cloned from that server', () => {
    expect(repositoryBody('acme/shop', 'https://api.github.com')).toEqual({ name: 'shop', sourceKind: 'github', source: 'acme/shop' });
    expect(repositoryBody('acme/shop', 'https://git.example.com/api/v3')).toEqual({ name: 'shop', sourceKind: 'url', source: 'https://git.example.com/acme/shop.git', githubRepo: 'acme/shop' });
  });
});

describe('PLQ-949: links and hints', () => {
  it('links to the right server and never carry the token', () => {
    const secret = { token: 'fake-token', org: 'acme', url: 'https://git.example.com/api/v3' };
    expect(tokenPage('github', secret)).toBe('https://git.example.com/settings/personal-access-tokens/new?name=Hive5&pull_requests=write&contents=write&actions=read&statuses=read');
    expect(tokenPage('github', { ...secret, url: 'https://api.acme.ghe.com' })).toContain('https://acme.ghe.com/settings/');
    expect(tokenPage('sentry', { ...secret, url: 'https://de.sentry.io' })).toBe('https://sentry.io/settings/acme/developer-settings/');
    expect(tokenPage('sentry', { org: '', url: '' })).toBe('https://sentry.io/orgredirect/organizations/:orgslug/settings/developer-settings/');
    expect(webhookPage('github', draft, 'acme/shop')).toBe('https://github.com/acme/shop/settings/hooks/new');
    expect(webhookPage('github', draft, null)).toBeNull();
  });

  it('names an address only when it is not the default', () => {
    expect(customUrl('github', 'https://api.github.com/')).toBeNull();
    expect(customUrl('sentry', 'https://de.sentry.io')).toBe('https://de.sentry.io');
  });

  it.each(['http://localhost:3000/x', 'http://127.0.0.1/x', 'http://192.168.1.5/x', 'http://172.20.0.1', 'http://100.80.1.2', 'http://hive', 'https://hive.tail1.ts.net', 'http://[::1]:3000'])(
    '%s is private',
    (url) => expect(isLocalAddress(url)).toBe(true),
  );
  it.each(['https://hive.example.com/x', 'http://172.32.0.1', 'http://100.128.0.1', 'http://8.8.8.8'])('%s is public', (url) => expect(isLocalAddress(url)).toBe(false));

  it('reads the reason of a failed test from the answer of the server', () => {
    const status = (code: number) => testHint(`The connection test failed: the service answered with HTTP status ${code}.`);
    expect([status(401), status(403), status(404), status(500)]).toEqual(['token', 'permission', 'address', 'other']);
    expect(testHint('Connected as bee, but no access to: acme/shop')).toBe('access');
  });
});
