import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AgentRunEvent } from '@hive/contracts';
import { defineTool, ProviderError, type PluginHost, type ProviderSessionOptions, type ProviderUserContext } from '@hive/plugin-sdk';
import { appServerArgs, codexEnv } from '../0.1.0/cli.ts';
import { CodexTurnMapper, normalizeRateLimits, unknownLimits } from '../0.1.0/events.ts';
import { createCodexProvider } from '../0.1.0/index.ts';
import { approvalTitle, codexModel, forbiddenPaths, permissionPolicy } from '../0.1.0/session.ts';

const FAKE = join(import.meta.dirname, 'fake-codex.mjs');
const log = { debug() {}, info() {}, warn() {}, error() {} };
const host = { log, dir: '', dataDir: '', hiveDataDir: '', baseUrl: '', manifest: {} } as unknown as PluginHost;

let dir: string;
let logFile: string;
let ctx: ProviderUserContext;
const saved = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hive-codex-'));
  logFile = join(dir, 'fake.log');
  ctx = { userId: 'u1', configDir: join(dir, 'home'), log };
  process.env['SESSION_SECRET'] = 'server-secret-never-leaks';
  fake();
});
afterEach(() => {
  process.env = { ...saved };
});

function fake(env: Record<string, string> = {}): void {
  mkdirSync(ctx.configDir, { recursive: true });
  writeFileSync(join(ctx.configDir, 'fake-env.json'), JSON.stringify({ FAKE_CODEX_LOG: logFile, ...env }));
}
function scenario(name: string): Record<string, string> {
  fake({ FAKE_CODEX_SCENARIO: name });
  return { DATABASE_URL: 'postgres://never' };
}

function received(): { method?: string; params?: Record<string, unknown>; codexHome?: string; secret?: string | null; args?: string[] }[] {
  if (!existsSync(logFile)) return [];
  return readFileSync(logFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
}

const provider = () => createCodexProvider(host, { bin: () => FAKE, login: { waitMs: 2000 } });

async function collect(it: AsyncIterable<AgentRunEvent>): Promise<AgentRunEvent[]> {
  const out: AgentRunEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

function sessionOptions(over: Partial<ProviderSessionOptions> = {}): ProviderSessionOptions {
  return { cwd: dir, systemPrompt: 'You are a Hive5 agent.', tools: [], toolContext: { orgId: 'o', actingUserId: 'u1' }, permissionMode: 'ask_first', ...over };
}

describe('mapping (unit)', () => {
  it('normalizes rate limits by window length; unknown windows stay null', () => {
    const l = normalizeRateLimits({ primary: { usedPercent: 12.5, windowDurationMins: 300, resetsAt: 1_800_000_000 }, secondary: null });
    expect(l.windows).toEqual([
      { id: 'five_hour', label: 'Session (5 hours)', usedPercent: 12.5, resetsAt: new Date(1_800_000_000_000).toISOString() },
      { id: 'seven_day', label: 'Week', usedPercent: null, resetsAt: null },
    ]);
    const next = normalizeRateLimits({ secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: null } }, l);
    expect(next.windows.map((w) => w.usedPercent)).toEqual([12.5, 40]);
    expect(unknownLimits().windows.every((w) => w.usedPercent === null)).toBe(true);
  });

  it('maps items to Claude-style tool events and sums token usage per turn', () => {
    const m = new CodexTurnMapper();
    const n = (method: string, params: Record<string, unknown>) => m.map({ method, params: { turnId: 't1', ...params } });
    n('turn/started', { turn: { id: 't1' } });
    expect(n('item/started', { item: { type: 'commandExecution', id: 'c1', command: 'npm test', cwd: '/w' } })).toEqual([
      { type: 'tool_use', id: 'c1', name: 'Bash', input: { command: 'npm test', cwd: '/w' } },
    ]);
    expect(n('item/completed', { item: { type: 'commandExecution', id: 'c1', status: 'failed', aggregatedOutput: 'boom', exitCode: 1 } })).toEqual([
      { type: 'tool_result', id: 'c1', output: 'boom', isError: true },
    ]);
    const file = n('item/started', { item: { type: 'fileChange', id: 'f1', changes: [{ path: 'a.ts', kind: { type: 'add' } }] } });
    expect(file[0]).toMatchObject({ name: 'Write', input: { file_path: 'a.ts', files: ['a.ts'] } });
    expect(n('item/started', { item: { type: 'mcpToolCall', id: 'x', server: 'github', tool: 'create_pr', arguments: { a: 1 } } })[0]).toMatchObject({ name: 'mcp__github__create_pr' });
    n('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 100, cachedInputTokens: 40, outputTokens: 10 } } });
    n('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 50, cachedInputTokens: 0, outputTokens: 5 } } });
    m.map({ method: 'thread/tokenUsage/updated', params: { turnId: 't0', tokenUsage: { last: { inputTokens: 999, outputTokens: 999 } } } });
    const end = n('turn/completed', { turn: { id: 't1', status: 'completed' } });
    expect(end).toEqual([{ type: 'usage', usage: { inputTokens: 110, outputTokens: 15, cacheReadTokens: 40, cacheWriteTokens: 0 } }]);
    expect(m.status).toBe('succeeded');
  });

  it('never widens the permission mode', () => {
    expect(permissionPolicy('read_only', '/w')).toMatchObject({ approvalPolicy: 'never', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: false } });
    expect(permissionPolicy('ask_first', '/w')).toMatchObject({ approvalPolicy: 'untrusted', sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/w'], networkAccess: false } });
    expect(permissionPolicy('full', '/w')).toMatchObject({ approvalPolicy: 'untrusted', sandbox: 'workspace-write', sandboxPolicy: { networkAccess: true } });
    expect(codexModel('sonnet')).toBeNull();
    expect(codexModel('default')).toBeNull();
    expect(codexModel('gpt-6.2-sol')).toBe('gpt-6.2-sol');
    expect(approvalTitle('Edit', { files: ['a', 'b'] })).toBe('Edit files: a, b');
    expect(forbiddenPaths(['src/a.ts', '../x', '/data/secret'], { allowedRoots: [dir], deniedPaths: [] }, dir)).toEqual(['../x', '/data/secret']);
  });

  it('builds a clean environment bound to the user CODEX_HOME', () => {
    const env = codexEnv('/data/users/u/codex', { GH_TOKEN: 'g', OPENAI_API_KEY: 'k', DATABASE_URL: 'x', CODEX_HOME: '/elsewhere' }, { PATH: '/bin', SESSION_SECRET: 's', OPENAI_API_KEY: 'k' });
    expect(env).toEqual({ PATH: '/bin', CODEX_HOME: '/data/users/u/codex', GH_TOKEN: 'g' });
    expect(appServerArgs()).toEqual(expect.arrayContaining(['app-server', '--listen', 'stdio://', 'cli_auth_credentials_store="file"']));
  });
});

describe('Codex provider with a fake app-server', () => {
  it('reports the account Codex uses and its limits', async () => {
    const p = provider();
    const status = await p.status(ctx);
    expect(status).toMatchObject({ provider: 'codex', connected: true, account: { email: 'ala@example.com', plan: 'ChatGPT Plus' } });
    const limits = await p.limits(ctx);
    expect(limits.windows.map((w) => [w.id, w.usedPercent])).toEqual([
      ['five_hour', 7],
      ['seven_day', 49],
    ]);
    const msgs = received();
    expect(msgs.length).toBeGreaterThan(0);
    expect(msgs.every((m) => m.secret === null && m.codexHome === ctx.configDir)).toBe(true);
  });

  it('shows limits as unknown (not 0) when Codex cannot read them', async () => {
    fake({ FAKE_CODEX_LIMITS: 'error' });
    const limits = await provider().limits(ctx);
    expect(limits).toMatchObject({ provider: 'codex', stale: true });
    expect(limits.windows.map((w) => w.usedPercent)).toEqual([null, null]);
  });

  it('reports a Codex CLI that cannot start as a readable start_failed login error', async () => {
    const broken = join(dir, 'broken-codex.sh');
    writeFileSync(broken, '#!/bin/sh\necho "unsupported flag" >&2\nexit 3\n', { mode: 0o755 });
    const p = createCodexProvider(host, { bin: () => broken, login: { waitMs: 2000 } });
    const err: unknown = await p.login.start(ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ code: 'start_failed' });
    expect(err instanceof Error && err.message).toMatch(/^Could not start the Codex login: /);
    expect(err instanceof Error && err.message).not.toContain(dir);
  });

  it('does not show the server data path when the login folder cannot be created', async () => {
    const blocker = join(dir, 'blocker');
    writeFileSync(blocker, '');
    const err: unknown = await provider()
      .login.start({ ...ctx, configDir: join(blocker, 'home') })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'start_failed', message: 'Could not prepare the Codex login folder on the server.' });
  });

  it('signs in with a device code and waits for the confirmation', async () => {
    const p = provider();
    const start = await p.login.start(ctx);
    expect(start).toMatchObject({ loginId: 'login_1', url: 'https://auth.example/codex/device', userCode: 'ABCD-1234', mode: 'device_code' });
    const status = await p.login.complete(ctx, { loginId: 'login_1', code: '' });
    expect(status.connected).toBe(true);
  });

  it('runs a turn: text, thinking, usage, rate limits and the thread id', async () => {
    const p = provider();
    const s = await p.createSession(ctx, sessionOptions({ env: scenario('text'), model: 'sonnet' }));
    const events = await collect(s.run('Hello'));
    expect(events.map((e) => e.type)).toEqual(['status', 'thinking', ...Array(3).fill('text_delta'), 'message', 'rate_limit', 'usage', 'done']);
    expect(events.at(-1)).toEqual({ type: 'done', result: 'Codex says: Hello', status: 'succeeded' });
    expect(events.find((e) => e.type === 'usage')).toEqual({ type: 'usage', usage: { inputTokens: 1200, outputTokens: 75, cacheReadTokens: 300, cacheWriteTokens: 0 } });
    expect(s.id).toBe('thr_fake_1');
    const start = received().find((m) => m.method === 'thread/start')!;
    expect(start.params).toMatchObject({ approvalPolicy: 'untrusted', sandbox: 'workspace-write', developerInstructions: 'You are a Hive5 agent.', cwd: dir });
    expect(start.params).not.toHaveProperty('model');
    await s.close();
  });

  it('asks a person before a command and declines when they refuse', async () => {
    const p = provider();
    const asked: { tool: string; input: unknown; title: string }[] = [];
    const s = await p.createSession(
      ctx,
      sessionOptions({
        env: scenario('approval'),
        requestApproval: async (r) => {
          asked.push(r);
          return false;
        },
      }),
    );
    const events = await collect(s.run('Clean up'));
    expect(asked).toEqual([{ tool: 'Bash', input: { command: 'rm -rf build', cwd: '/w' }, title: 'Run command: rm -rf build' }]);
    expect(events.find((e) => e.type === 'tool_result')).toMatchObject({ isError: true, output: 'Command declined.' });
    const answer = received().find((m) => m.method === undefined && (m as { result?: { decision?: string } }).result?.decision);
    expect((answer as unknown as { result: { decision: string } }).result.decision).toBe('decline');
    await s.close();
  });

  it('accepts a file change only after the approval card is accepted', async () => {
    const p = provider();
    const asked: string[] = [];
    const s = await p.createSession(
      ctx,
      sessionOptions({
        env: scenario('filechange'),
        requestApproval: async (r) => {
          asked.push(r.title);
          return true;
        },
      }),
    );
    const events = await collect(s.run('Fix the file'));
    expect(asked).toEqual(['Edit file src/a.ts']);
    expect(events.at(-1)).toMatchObject({ status: 'succeeded', result: 'Done.' });
    await s.close();
  });

  it('never approves in read-only mode', async () => {
    const p = provider();
    let asked = 0;
    const s = await p.createSession(
      ctx,
      sessionOptions({
        env: scenario('approval'),
        permissionMode: 'read_only',
        requestApproval: async () => {
          asked += 1;
          return true;
        },
      }),
    );
    const events = await collect(s.run('x'));
    expect(asked).toBe(0);
    expect(events.at(-1)).toMatchObject({ result: 'I did not get permission.' });
    await s.close();
  });

  it('serves Hive5 tools as dynamic tools (approval for write tools in ask_first)', async () => {
    const p = provider();
    const calls: unknown[] = [];
    const tool = defineTool({
      name: 'post_note',
      description: 'Saves a note',
      inputSchema: z.object({ text: z.string() }),
      handler: async (input) => {
        calls.push(input);
        return { content: 'saved' };
      },
    });
    const asked: string[] = [];
    const s = await p.createSession(
      ctx,
      sessionOptions({
        env: scenario('tool'),
        tools: [tool],
        requestApproval: async (r) => {
          asked.push(r.tool);
          return true;
        },
      }),
    );
    const events = await collect(s.run('Take a note'));
    expect(asked).toEqual(['mcp__hive__post_note']);
    expect(calls).toEqual([{ text: 'hi' }]);
    expect(events.find((e) => e.type === 'tool_use')).toMatchObject({ name: 'mcp__hive__post_note' });
    expect(events.at(-1)).toMatchObject({ result: 'Tool: saved' });
    const start = received().find((m) => m.method === 'thread/start')!;
    expect(JSON.stringify(start.params?.['dynamicTools'])).toContain('post_note');
    await s.close();
  });

  it('reports a failed turn with a readable message', async () => {
    const s = await provider().createSession(ctx, sessionOptions({ env: scenario('fail') }));
    const events = await collect(s.run('x'));
    expect(events.find((e) => e.type === 'error')).toMatchObject({ message: expect.stringMatching(/The Codex plan limit is used up/) });
    expect(events.at(-1)).toMatchObject({ status: 'failed' });
    await s.close();
  });

  it('fails the turn when the process dies', async () => {
    const s = await provider().createSession(ctx, sessionOptions({ env: scenario('crash') }));
    const events = await collect(s.run('x'));
    expect(events.find((e) => e.type === 'error')).toMatchObject({ message: expect.stringMatching(/The Codex process exited \(code 3\)/) });
    expect(events.at(-1)).toMatchObject({ status: 'failed' });
  });

  it('interrupts a running turn', async () => {
    const s = await provider().createSession(ctx, sessionOptions({ env: scenario('interrupt') }));
    const out: AgentRunEvent[] = [];
    for await (const e of s.run('x')) {
      out.push(e);
      if (e.type === 'message') void s.interrupt();
    }
    expect(out.at(-1)).toMatchObject({ type: 'done', status: 'cancelled' });
    expect(received().some((m) => m.method === 'turn/interrupt')).toBe(true);
    await s.close();
  });
});
