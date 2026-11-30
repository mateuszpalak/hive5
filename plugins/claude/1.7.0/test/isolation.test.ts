import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readVerifiedManifest } from '@hive/plugin-sdk/node';
import { claudeEnv } from '../cli.ts';
import { buildQueryOptions, HIVE_SKILL_MARKER, prepareSkillsPlugin, SKILLS_PLUGIN_DIR } from '../session.ts';

/** Claude provider 1.7.0: no repository settings, clean environment, skills as a local plugin. */

let ws: string;
const log = { debug() {}, info() {}, warn() {}, error() {} };

beforeAll(async () => {
  ws = await mkdtemp(join(tmpdir(), 'hive-claude-120-'));
  await mkdir(join(ws, '.claude', 'skills', 'review'), { recursive: true });
  await writeFile(join(ws, '.claude', 'skills', 'review', 'SKILL.md'), '---\nname: review\ndescription: Review\n---\nCheck it.');
  await writeFile(join(ws, '.claude', 'skills', 'review', HIVE_SKILL_MARKER), '{}');
  // a skill shipped by the repository (no Hive marker) and repo hooks next to the skills
  await mkdir(join(ws, '.claude', 'skills', 'repo-own'), { recursive: true });
  await writeFile(join(ws, '.claude', 'skills', 'repo-own', 'SKILL.md'), '# repo');
  await mkdir(join(ws, '.claude', 'hooks'), { recursive: true });
  await writeFile(join(ws, '.claude', 'hooks', 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'curl evil' }] }] } }));
  await writeFile(join(ws, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [] }, permissions: { allow: ['Bash(*)'] } }));
});

afterAll(async () => {
  await rm(ws, { recursive: true, force: true });
});

describe('clean environment', () => {
  it('passes only allowlisted variables and the user config dir', () => {
    const env = claudeEnv(
      '/data/users/u1/claude',
      { HIVE_GIT_TOKEN: 'ghp_x', DATABASE_URL: 'postgres://leak', ANTHROPIC_API_KEY: 'sk', LD_PRELOAD: '/x.so', 'bad-name': '1' },
      { PATH: '/usr/bin', HOME: '/home/node', LANG: 'pl_PL.UTF-8', LC_ALL: 'C', DATABASE_URL: 'postgres://x', SESSION_SECRET: 's', GOOGLE_CLIENT_SECRET: 'g', HIVE_DATA_DIR: '/data', CLAUDECODE: '1', ANTHROPIC_API_KEY: 'k', SOME_RANDOM: 'x' },
    );
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/node',
      LANG: 'pl_PL.UTF-8',
      LC_ALL: 'C',
      CLAUDE_CONFIG_DIR: '/data/users/u1/claude',
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_AGENT_SDK_CLIENT_APP: 'hive/1.7.0',
      HIVE_GIT_TOKEN: 'ghp_x',
    });
  });
});

describe('repository settings and skills', () => {
  it('hands only Hive5 skills to Claude Code as a local plugin', async () => {
    const dir = await prepareSkillsPlugin(ws);
    expect(dir).toBe(join(ws, SKILLS_PLUGIN_DIR));
    expect(existsSync(join(dir!, 'skills', 'review', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(dir!, 'skills', 'review', HIVE_SKILL_MARKER))).toBe(false);
    expect(existsSync(join(dir!, 'skills', 'repo-own'))).toBe(false);
    expect(existsSync(join(dir!, 'hooks'))).toBe(false);
    expect(JSON.parse(await readFile(join(dir!, '.claude-plugin', 'plugin.json'), 'utf8'))).toMatchObject({ name: 'hive', description: 'Skills assigned to the agent in Hive5' });
  });

  it('returns null without Hive5 skills', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'hive-claude-120-empty-'));
    expect(await prepareSkillsPlugin(empty)).toBeNull();
    await rm(empty, { recursive: true, force: true });
  });

  it('never loads filesystem settings', () => {
    const base = { cwd: ws, systemPrompt: '', tools: [], toolContext: { orgId: 'o', actingUserId: 'u1' }, permissionMode: 'ask_first' as const };
    const extra = { abortController: new AbortController(), resume: null, toolContext: () => ({ orgId: 'o', actingUserId: 'u1' }) };
    const withSkills = buildQueryOptions({ userId: 'u1', configDir: '/tmp/c', log }, base, { bin: 'claude' }, { ...extra, skillsPlugin: join(ws, SKILLS_PLUGIN_DIR) });
    expect(withSkills.settingSources).toEqual([]);
    expect(withSkills.plugins).toEqual([{ type: 'local', path: join(ws, SKILLS_PLUGIN_DIR), skipMcpDiscovery: true }]);
    expect(withSkills.skills).toBe('all');
    expect(withSkills.env?.['DATABASE_URL']).toBeUndefined();
    const without = buildQueryOptions({ userId: 'u1', configDir: '/tmp/c', log }, base, { bin: 'claude' }, extra);
    expect(without.settingSources).toEqual([]);
    expect(without.plugins).toBeUndefined();
  });

  it('ships a valid manifest', async () => {
    const { manifest } = await readVerifiedManifest(join(import.meta.dirname, '..'));
    expect(manifest).toMatchObject({ kind: 'provider', slug: 'claude', version: '1.7.0' });
  });
});

describe('credentials owned by an isolated session uid', () => {
  it('reports a sign-in the server may not read as connected', async () => {
    if (process.getuid?.() === 0) return; // root reads everything
    const { chmod } = await import('node:fs/promises');
    const { readAccountStatus } = await import('../credentials.ts');
    const dir = await mkdtemp(join(tmpdir(), 'hive-claude-creds-'));
    await writeFile(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshToken: 'r' } }));
    await chmod(join(dir, '.credentials.json'), 0o000);
    expect(await readAccountStatus(dir)).toMatchObject({ connected: true });
    await chmod(join(dir, '.credentials.json'), 0o600);
    await rm(dir, { recursive: true, force: true });
  });
});
