import { describe, expect, it } from 'vitest';
import { isTauri, normalizeServerUrl, platform } from './index';

describe('platform adapter (browser)', () => {
  it('detects the browser and uses same-origin URLs', () => {
    expect(isTauri()).toBe(false);
    expect(platform.kind).toBe('web');
    expect(platform.serverUrl()).toBe('');
    expect(platform.needsServerSetup()).toBe(false);
    expect(platform.wsUrl()).toMatch(/^ws:\/\/[^/]+\/ws$/);
  });

  it('normalizes server URLs', () => {
    expect(normalizeServerUrl('minipc.example.ts.net:10000')).toBe('https://minipc.example.ts.net:10000');
    expect(normalizeServerUrl('http://localhost:3560/')).toBe('http://localhost:3560');
    expect(normalizeServerUrl('  https://hive.example.com/base/  ')).toBe('https://hive.example.com/base');
    expect(normalizeServerUrl('')).toBe('');
  });
});
