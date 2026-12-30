import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@hive/plugin-sdk';
import { readVerifiedManifest } from '@hive/plugin-sdk/node';
import { createGitHubPlugin, settingsFields, settingsSchema, type GitHubSettings } from '../0.2.1/index.ts';
import { hiddenMarker } from '../0.2.1/extensions.ts';

const settings: GitHubSettings = settingsSchema.parse({ token: 'ghp_test', webhookSecret: 's', repos: [{ projectId: 'proj-1', repo: 'acme/web' }] });
const KEY = '6f1c2b8e-1d4a-4c3b-9a55-0c7d2e3f4a5b:pr:1';

function ctxWith(fetchImpl: typeof fetch): AppContext<GitHubSettings> {
  return { orgId: 'org-1', settings, log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }, kv: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, fetch: fetchImpl, emit: vi.fn() };
}

const pull = (body: string) => ({
  number: 7,
  title: 'Login',
  body,
  html_url: 'https://github.com/acme/web/pull/7',
  state: 'open',
  user: { login: 'ala' },
  head: { ref: 'feat/login', sha: 'abc123' },
  base: { ref: 'main' },
});

describe('github manifest and texts', () => {
  it('ships a valid manifest with English settings labels', async () => {
    const { manifest } = await readVerifiedManifest(join(import.meta.dirname, '../0.2.1'));
    expect(manifest).toMatchObject({ kind: 'app', slug: 'github', version: '0.2.1' });
    expect(settingsFields.map((f) => f.label)).toEqual(['Access token', 'Webhook secret', 'Default repository', 'API URL']);
    expect(settingsFields[0]!.help).toContain('Contents (read/write)');
  });

  it('keeps the PR marker and explains a foreign PR in English', async () => {
    expect(hiddenMarker(KEY)).toBe(`<!-- hive:${KEY} -->`);
    let pulls = [pull(`Description\n\n${hiddenMarker(KEY)}`)];
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(pulls), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    const check = createGitHubPlugin().actionChecks['github.create_pr']!;
    const input = { title: 'x', head: 'feat/login' };
    await expect(check.check(ctxWith(fetchImpl), input, KEY)).resolves.toMatchObject({ status: 'found' });
    pulls = [pull('by hand')];
    await expect(check.check(ctxWith(fetchImpl), input, KEY)).resolves.toEqual({
      status: 'unknown',
      reason: 'An open pull request #7 without the Hive5 marker already exists from the branch feat/login',
    });
  });
});
