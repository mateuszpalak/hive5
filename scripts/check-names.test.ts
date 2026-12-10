import { describe, expect, it } from 'vitest';
import { ALLOWED, FORBIDDEN, findNames, hashName, scan } from './check-names.ts';

const planted = new Set([hashName('quuxbot'), hashName('like frobnitz studio')]);

describe('hashName', () => {
  it('ignores case, punctuation and spacing', () => {
    expect(hashName('Like  Frobnitz-Studio')).toBe(hashName('like frobnitz studio'));
    expect(hashName('quuxbot')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('findNames', () => {
  it('finds a forbidden word and a phrase split over lines', () => {
    const text = 'intro\nBuilt on QuuxBot ideas.\nA board like\nFrobnitz Studio has.\n';
    expect(findNames(text, planted)).toEqual([2, 3]);
  });

  it('ignores a word that only contains a forbidden one', () => {
    expect(findNames('quuxbots and frobnitz studio alone', planted)).toEqual([]);
  });
});

describe('scan', () => {
  const files: Record<string, string> = {
    'docs/a.md': 'clean\nideas from quuxbot\n',
    NOTICE: 'Included code: quuxbot\n',
    'plugins/x/0.1.0/README.md': 'quuxbot\n',
    'plugins/x/0.2.0/README.md': 'quuxbot\n',
    'image.png': '',
  };
  const read = (path: string): string | null => (path.endsWith('.png') ? null : (files[path] ?? null));

  it('fails with file:line outside the allowlist and published older versions', () => {
    const hits = scan(Object.keys(files), read, planted, new Set(['NOTICE']));
    expect(hits).toEqual([
      { path: 'docs/a.md', line: 2 },
      { path: 'plugins/x/0.2.0/README.md', line: 1 },
    ]);
  });
});

describe('the real name list', () => {
  it('holds hashes only', () => {
    expect(FORBIDDEN.size).toBeGreaterThan(0);
    for (const h of FORBIDDEN) expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(ALLOWED.has('NOTICE')).toBe(true);
  });

  it('lets real integrations and plain words through', () => {
    const text = [
      'Channels, threads and DMs for people and agents.',
      'The herdr integration, Orca, Rex, Claude, Codex, OpenAI and a ChatGPT account.',
      'GitHub, GitLab, Linear, Sentry, Jira, Notion, Vercel, Tailscale and a Slack bot.',
      'Bees buzz; the cursor moves; a linear scale.',
    ].join('\n');
    expect(findNames(text, FORBIDDEN)).toEqual([]);
  });
});
