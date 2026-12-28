import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { decidePermission } from '../0.1.1/permissions.ts';
import { SandboxGuard } from '../0.1.1/sandbox.ts';
import { buildQueryOptions } from '../0.1.1/session.ts';

const base = mkdtempSync(join(tmpdir(), 'hive-sandbox-'));
const repoRoot = join(base, 'repo');
const dataDir = join(repoRoot, 'data');
const ws = join(dataDir, 'workspaces', 'task-1');
const users = join(dataDir, 'users');
mkdirSync(ws, { recursive: true });
mkdirSync(join(users, 'u2', 'claude'), { recursive: true });
writeFileSync(join(users, 'u2', 'claude', '.credentials.json'), '{}');
writeFileSync(join(repoRoot, '.env'), 'SESSION_SECRET=x');
symlinkSync(join(users, 'u2'), join(ws, 'escape'));

const guard = new SandboxGuard({ allowedRoots: [ws], deniedPaths: [dataDir, users, repoRoot] });

describe('SandboxGuard', () => {
  it('allows files inside the workspace (even though its ancestors are denied)', () => {
    expect(guard.checkTool('Read', { file_path: join(ws, 'src/index.ts') }).ok).toBe(true);
    expect(guard.checkTool('Read', { file_path: 'src/index.ts' }).ok).toBe(true);
    expect(guard.checkTool('Glob', { pattern: '**/*.ts' }).ok).toBe(true);
    expect(guard.checkTool('Grep', { pattern: 'TODO', path: ws }).ok).toBe(true);
    expect(guard.checkTool('Edit', { file_path: join(ws, 'a.ts') }).ok).toBe(true);
  });

  it('denies other users credentials, the repo .env, /proc and paths outside the workspace', () => {
    expect(guard.checkTool('Read', { file_path: join(users, 'u2', 'claude', '.credentials.json') }).ok).toBe(false);
    expect(guard.checkTool('Read', { file_path: join(repoRoot, '.env') }).ok).toBe(false);
    expect(guard.checkTool('Read', { file_path: '/proc/1/environ' }).ok).toBe(false);
    expect(guard.checkTool('Read', { file_path: '/etc/passwd' }).ok).toBe(false);
    expect(guard.checkTool('Read', { file_path: '../../users/u2/claude/.credentials.json' }).ok).toBe(false);
    expect(guard.checkTool('Glob', { pattern: '/home/**/*' }).ok).toBe(false);
    expect(guard.checkTool('Glob', { pattern: '../../**/.credentials.json' }).ok).toBe(false);
    expect(guard.checkTool('Grep', { pattern: 'x', path: users }).ok).toBe(false);
    expect(guard.checkTool('Write', { file_path: join(repoRoot, 'apps/x.ts') }).ok).toBe(false);
  });

  it('resolves symlinks out of the workspace', () => {
    expect(guard.checkTool('Read', { file_path: join(ws, 'escape', 'claude', '.credentials.json') }).ok).toBe(false);
    expect(guard.checkTool('LS', { path: 'escape' }).ok).toBe(false);
  });

  it('blocks secret file names even inside the workspace', () => {
    expect(guard.checkTool('Read', { file_path: join(ws, '.env') }).ok).toBe(false);
    expect(guard.checkTool('Read', { file_path: join(ws, '.env.example') }).ok).toBe(true);
  });

  it('scans shell commands for denied locations', () => {
    expect(guard.checkTool('Bash', { command: 'npm test' }).ok).toBe(true);
    expect(guard.checkTool('Bash', { command: 'git status && ls src' }).ok).toBe(true);
    expect(guard.checkTool('Bash', { command: `ls ${ws}/src` }).ok).toBe(true);
    expect(guard.checkTool('Bash', { command: 'cat /proc/1/environ' }).ok).toBe(false);
    expect(guard.checkTool('Bash', { command: 'tr "\\0" "\\n" < /proc/self/../1/environ' }).ok).toBe(false);
    expect(guard.checkTool('Bash', { command: `cat ${users}/u2/claude/.credentials.json` }).ok).toBe(false);
    expect(guard.checkTool('Bash', { command: `cat ${repoRoot}/apps/server/x` }).ok).toBe(false);
    expect(guard.checkTool('Bash', { command: 'cat .env' }).ok).toBe(false);
    expect(guard.checkTool('Bash', { command: 'cp .env.example .env.local' }).ok).toBe(true);
  });

  it('ignores non-file tools', () => {
    expect(guard.checkTool('mcp__hive__search_knowledge', { query: '/proc' }).ok).toBe(true);
  });
});

describe('permissions', () => {
  it('does not auto-allow WebFetch (exfiltration channel)', () => {
    expect(decidePermission('read_only', 'WebFetch', new Set())).toBe('deny');
    expect(decidePermission('ask_first', 'WebFetch', new Set())).toBe('ask');
    expect(decidePermission('read_only', 'Read', new Set())).toBe('allow');
  });
});

describe('buildQueryOptions sandbox', () => {
  const log = { debug() {}, info() {}, warn() {}, error() {} };
  const options = buildQueryOptions(
    { userId: 'u1', configDir: join(users, 'u1', 'claude'), log },
    { cwd: ws, systemPrompt: '', tools: [], toolContext: { orgId: 'o', actingUserId: 'u1' }, permissionMode: 'full', sandbox: { allowedRoots: [ws], deniedPaths: [dataDir, users, repoRoot] } },
    { bin: 'claude', createSdkMcpServer },
    { abortController: new AbortController(), resume: null, toolContext: () => ({ orgId: 'o', actingUserId: 'u1' }) },
  );

  it('denies out-of-workspace reads in canUseTool even in full mode', async () => {
    const res = await options.canUseTool!('Read', { file_path: join(repoRoot, '.env') }, { signal: new AbortController().signal } as never);
    expect(res?.behavior).toBe('deny');
    const ok = await options.canUseTool!('Read', { file_path: join(ws, 'a.ts') }, { signal: new AbortController().signal } as never);
    expect(ok?.behavior).toBe('allow');
  });

  it('registers a PreToolUse hook that denies before permission rules apply', async () => {
    const hook = options.hooks!.PreToolUse![0]!.hooks[0]!;
    const out = await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cat /proc/1/environ' }, tool_use_id: 't' } as never, 't', {
      signal: new AbortController().signal,
    });
    expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    const pass = await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 't' } as never, 't', { signal: new AbortController().signal });
    expect(pass).toEqual({});
  });
});
