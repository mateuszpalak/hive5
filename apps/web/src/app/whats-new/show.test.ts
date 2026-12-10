import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseReleaseVersion } from '@hive/contracts';
import { releaseMessages } from './releases.messages';
import { RELEASES, type Release } from './releases';
import { releasesUpTo, whatsNewFor } from './show';
import { APP_VERSION } from './version';

const rel = (version: string): Release => ({ version, date: '2026-12-05', title: '0.1.0.title', summary: '0.1.0.summary', highlights: [] });
const versions = (d: ReturnType<typeof whatsNewFor>) => (d.kind === 'show' ? d.releases.map((r) => r.version) : d.kind);

describe('whatsNewFor (D77)', () => {
  const releases = [rel('0.2.0'), rel('0.4.0'), rel('0.3.0'), rel('1.0.0')];

  it('stamps the running version for a person without a previous value (brand new) and shows nothing', () => {
    expect(whatsNewFor(releases, '0.4.0', null)).toEqual({ kind: 'stamp', version: '0.4.0' });
  });

  it('shows the release of a newer running version once', () => {
    expect(versions(whatsNewFor(releases, '0.2.0', '0.1.0'))).toEqual(['0.2.0']);
    expect(whatsNewFor(releases, '0.2.0', '0.2.0')).toEqual({ kind: 'none' });
  });

  it('shows every skipped release, newest first, never a version newer than the app', () => {
    expect(versions(whatsNewFor(releases, '0.4.0', '0.1.0'))).toEqual(['0.4.0', '0.3.0', '0.2.0']);
    expect(versions(whatsNewFor(releases, '0.4.0', '0.2.0'))).toEqual(['0.4.0', '0.3.0']);
  });

  it('shows nothing for a version without an entry, unless an older unseen one has one', () => {
    expect(whatsNewFor(releases, '0.4.1', '0.4.0')).toEqual({ kind: 'none' });
    expect(versions(whatsNewFor(releases, '0.4.1', '0.3.0'))).toEqual(['0.4.0']);
  });

  it('shows nothing on an older build than the last seen one, or with a malformed app version', () => {
    expect(whatsNewFor(releases, '0.3.0', '0.4.0')).toEqual({ kind: 'none' });
    expect(whatsNewFor(releases, 'dev', '0.1.0')).toEqual({ kind: 'none' });
  });

  it('compares numerically and treats a pre-release as before its release', () => {
    expect(versions(whatsNewFor([rel('0.10.0'), rel('0.9.0')], '0.10.0', '0.9.0'))).toEqual(['0.10.0']);
    expect(whatsNewFor([rel('0.3.0')], '0.3.0-preview.1', '0.2.0')).toEqual({ kind: 'none' });
  });

  it('lists the releases up to the running version for the page', () => {
    expect(releasesUpTo(releases, '0.3.5').map((r) => r.version)).toEqual(['0.3.0', '0.2.0']);
  });
});

describe('the release notes data (D77)', () => {
  const en = releaseMessages.catalogs.en as Record<string, unknown>;
  const keysOf = (r: Release) => [r.title, r.summary, ...r.highlights.flatMap((h) => [h.title, h.body]), ...(r.details ?? [])];

  it('has valid, unique versions, newest first, with 3 to 5 highlights and dates', () => {
    const vs = RELEASES.map((r) => r.version);
    expect(new Set(vs).size).toBe(vs.length);
    expect(releasesUpTo(RELEASES, '999.0.0').map((r) => r.version)).toEqual(vs);
    for (const r of RELEASES) {
      expect(parseReleaseVersion(r.version), r.version).not.toBeNull();
      expect(r.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(r.highlights.length, r.version).toBeGreaterThanOrEqual(3);
      expect(r.highlights.length, r.version).toBeLessThanOrEqual(5);
    }
  });

  it('names only keys that exist, and every key of the catalog belongs to a release', () => {
    const used = RELEASES.flatMap(keysOf);
    for (const k of used) expect(en[k], k).toBeTypeOf('string');
    expect(Object.keys(en).sort()).toEqual([...new Set(used)].sort());
    // English and Polish parity is checked for every catalog by lib/i18n/i18n.test.tsx
    expect(Object.keys(releaseMessages.catalogs.pl).sort()).toEqual(Object.keys(en).sort());
  });
});

describe('one app version (D77)', () => {
  const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as { version: string };

  it('injects the desktop version into the web build, and the packages agree', () => {
    const desktop = json('../../../../desktop/package.json').version;
    expect(APP_VERSION).toBe(desktop);
    expect(json('../../../package.json').version).toBe(desktop);
    expect(json('../../../../desktop/src-tauri/tauri.conf.json').version).toBe(desktop);
  });
});
