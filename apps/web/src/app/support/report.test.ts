import { describe, expect, it } from 'vitest';
import { API_CONTRACT_REVISION, readServerContract, SERVER_CAPABILITIES } from '@hive/contracts';
import { browserName, buildReport, osName, type ReportInput } from './report';

const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const WIN_EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0';
const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const LINUX_FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';

const base: ReportInput = {
  now: new Date('2026-11-29T17:00:00Z'),
  kind: 'web',
  appVersion: null,
  serverVersion: '1.4.0',
  contract: readServerContract({ contractRevision: API_CONTRACT_REVISION, capabilities: [...SERVER_CAPABILITIES] }),
  userAgent: MAC_CHROME,
  language: 'pl-PL',
  connection: 'połączono',
};

describe('support report (PLQ-466)', () => {
  it('names the OS family and the browser', () => {
    expect([MAC_CHROME, WIN_EDGE, IPHONE_SAFARI, LINUX_FIREFOX].map(osName)).toEqual(['macOS', 'Windows', 'iOS', 'Linux']);
    expect([MAC_CHROME, WIN_EDGE, IPHONE_SAFARI, LINUX_FIREFOX].map(browserName)).toEqual(['Chrome 140', 'Edge 140', 'Safari 18', 'Firefox 140']);
  });

  it('lists versions, contract revisions and platform, then blanks for the description', () => {
    const text = buildReport(base);
    expect(text).toContain('Data: 2026-11-29T17:00:00.000Z');
    expect(text).toContain('Aplikacja: przeglądarka');
    expect(text).toContain(`Kontrakt aplikacji: rewizja ${API_CONTRACT_REVISION}`);
    expect(text).toContain('Serwer: wersja 1.4.0');
    expect(text).toContain(`Kontrakt serwera: rewizja ${API_CONTRACT_REVISION} (zgodne)`);
    expect(text).not.toContain('Brakujące funkcje');
    expect(text).toContain('System: macOS');
    expect(text).toContain('Przeglądarka: Chrome 140');
    expect(text).toContain('Połączenie na żywo: połączono');
    expect(text).toMatch(/Co się stało:\n\nJak to powtórzyć \(kroki\):\n\nCzego się spodziewałem\(-am\):/);
  });

  it('says what is unknown or outdated instead of guessing', () => {
    const text = buildReport({ ...base, kind: 'desktop', appVersion: null, serverVersion: null, contract: readServerContract({ contractRevision: 0 }) });
    expect(text).toContain('Aplikacja: aplikacja desktop (wersja nieznana)');
    expect(text).not.toContain('Przeglądarka:');
    expect(text).toContain('Serwer: wersja nieznana');
    expect(text).toContain(`Kontrakt serwera: rewizja 0 (serwer wymaga aktualizacji, potrzebna rewizja ${API_CONTRACT_REVISION})`);
    const older = readServerContract({ contractRevision: API_CONTRACT_REVISION, capabilities: SERVER_CAPABILITIES.filter((c) => c !== 'dm-tabs') });
    expect(buildReport({ ...base, contract: older })).toContain('Brakujące funkcje serwera: dm-tabs');
    expect(buildReport({ ...base, contract: null })).toMatch(/Kontrakt serwera: nieznany\n/);
    expect(buildReport({ ...base, kind: 'desktop', appVersion: '1.2.3' })).toContain('Aplikacja: aplikacja desktop 1.2.3');
  });

  it('carries nothing personal: no user agent string, server address or e-mail', () => {
    const text = buildReport(base);
    expect(text).not.toContain('Mozilla');
    expect(text).not.toMatch(/https?:\/\//);
    expect(text).not.toMatch(/@/);
  });
});
