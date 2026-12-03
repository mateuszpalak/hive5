import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProviderSessionOptions } from '@hive/plugin-sdk';

/**
 * A fake `claude` provider plugin for server tests (no CLI, no network). Behaviour is driven by
 * the prompt and by `globalThis.__fakeClaude`:
 *   "tool:<name> <json>"  → calls the Hive5 tool and reports the result
 *   lines "write:<path> <json string>" → writes those files into the session's cwd (PLQ-429)
 *   "approve"             → asks for a tool approval and answers with the decision
 *   "calls:<json>"        → asks for approval of each `{tool, input, title}` ("{cwd}" = workspace); result = JSON booleans
 *   "…tool `<name>` with the input <json>." (an "Approve and finish" turn) → asks twice for that call; result = JSON booleans
 *   "wait"                → runs until cancelled
 *   "fail"                → reports an error
 *   "long"                → many tool steps (40 ms apart) until done or interrupted (F7 pause)
 */

export interface FakeClaudeState {
  connected: boolean;
  sessions: (ProviderSessionOptions & { configDir: string })[];
  prompts: string[];
  loggedOut: string[];
  /** PLQ-433: what each plan-first turn tried (`bash:<approved>,post:<ok|refused>`) */
  tried?: string[];
  /** PLQ-433: force how the plan is handed over (default: by the prompt) */
  planVia?: 'callback' | 'tool' | 'exit';
  /** PLQ-433: the command a plan-first turn tries (default `npm test`) */
  planBash?: string;
}

export function fakeState(): FakeClaudeState {
  const g = globalThis as { __fakeClaude?: FakeClaudeState };
  g.__fakeClaude ??= { connected: true, sessions: [], prompts: [], loggedOut: [] };
  return g.__fakeClaude;
}

const SDK = join(import.meta.dirname, '../../../packages/plugin-sdk/src/index.ts');

const SOURCE = `import { defineProviderPlugin } from ${JSON.stringify(SDK)};
const state = () => globalThis.__fakeClaude;
export default defineProviderPlugin((host) => ({
  id: 'claude',
  name: 'Claude (fake)',
  models: [{ id: 'sonnet', label: 'Sonnet' }],
  login: {
    start: async (ctx) => ({ loginId: 'login-' + ctx.userId, url: 'https://claude.ai/oauth/authorize?fake', instructions: 'Paste the code', expiresAt: new Date(Date.now() + 600000).toISOString() }),
    complete: async (ctx, input) => {
      if (input.code !== 'ok#state') throw Object.assign(new Error('The code was refused'), { code: 'refused', name: 'LoginError' });
      state().connected = true;
      return { provider: 'claude', connected: true, account: { email: 'ala@example.com', plan: 'Max' }, checkedAt: new Date().toISOString() };
    },
  },
  status: async (ctx) => ({ provider: 'claude', connected: state().connected, ...(state().connected ? { account: { email: 'ala@example.com' } } : {}), checkedAt: new Date().toISOString() }),
  logout: async (ctx) => { state().connected = false; state().loggedOut.push(ctx.userId); },
  limits: async (ctx, opts) => ({ provider: 'claude', windows: [{ id: 'five_hour', label: 'Session (5 hours)', usedPercent: 37, resetsAt: '2030-01-01T00:00:00.000Z' }], fetchedAt: new Date().toISOString(), stale: false }),
  createSession: async (ctx, options) => {
    state().sessions.push({ ...options, configDir: ctx.configDir });
    let id = options.resumeSessionId ?? null;
    let interrupted = false;
    return {
      get id() { return id; },
      async *run(prompt, runOpts = {}) {
        state().prompts.push(prompt);
        id = id ?? 'fake-session-' + Math.random().toString(36).slice(2);
        yield { type: 'status', status: 'running' };
        yield { type: 'text_delta', text: 'Thinking' };
        if (prompt.startsWith('tool:')) {
          const [, rest] = prompt.split('tool:');
          const space = rest.indexOf(' ');
          const name = space === -1 ? rest : rest.slice(0, space);
          const input = space === -1 ? {} : JSON.parse(rest.slice(space + 1));
          const tool = options.tools.find((t) => t.name === name);
          yield { type: 'tool_use', id: 't1', name, input };
          const parsed = tool.inputSchema.parse(input);
          const out = await tool.handler(parsed, { ...options.toolContext, signal: runOpts.signal });
          yield { type: 'tool_result', id: 't1', output: out.content, isError: !!out.isError };
          yield { type: 'message', text: JSON.stringify(out.content) };
          yield { type: 'done', result: JSON.stringify(out.content), status: out.isError ? 'failed' : 'succeeded' };
          return;
        }
        const writes = prompt.split('\\n').map((l) => /^write:(\\S+) (.*)$/.exec(l)).filter(Boolean);
        if (writes.length) {
          const { mkdir, writeFile } = await import('node:fs/promises');
          const { dirname, join } = await import('node:path');
          for (const [, path, content] of writes) {
            const file = join(options.cwd, path);
            await mkdir(dirname(file), { recursive: true });
            yield { type: 'tool_use', id: 'w-' + path, name: 'Write', input: { file_path: file, content: JSON.parse(content) } };
            await writeFile(file, JSON.parse(content));
            yield { type: 'tool_result', id: 'w-' + path, output: 'ok', isError: false };
          }
          yield { type: 'message', text: 'Files saved' };
          yield { type: 'done', result: 'Files saved', status: 'succeeded' };
          return;
        }
        if (prompt.startsWith('calls:')) {
          // PLQ-428: a list of tool calls that each ask for approval ("{cwd}" = the workspace)
          const calls = JSON.parse(prompt.slice('calls:'.length).split('{cwd}').join(options.cwd));
          const results = [];
          for (let i = 0; i < calls.length; i++) {
            const c = calls[i];
            yield { type: 'tool_use', id: 'c' + i, name: c.tool, input: c.input };
            const ok = await options.requestApproval({ tool: c.tool, input: c.input, title: c.title ?? c.tool });
            results.push(ok);
            yield { type: 'tool_result', id: 'c' + i, output: ok ? 'ok' : 'denied', isError: !ok };
          }
          yield { type: 'message', text: JSON.stringify(results) };
          yield { type: 'done', result: JSON.stringify(results), status: 'succeeded' };
          return;
        }
        if (prompt.startsWith('plan') || prompt.includes('revision of the plan') || prompt.includes('has been approved by a person')) {
          // PLQ-433: a plan-first turn tries side effects (Bash through the approval path, a
          // non-read-only Hive5 tool), then hands the plan over: "plan" through the provider's
          // submitPlan (Claude ExitPlanMode), "plan-tool" through the Hive5 tool submit_plan,
          // "plan-exit" as an ExitPlanMode tool approval (hive5-core / device path)
          const tried = [];
          const command = state().planBash ?? 'npm test';
          const bash = await options.requestApproval({ tool: 'Bash', input: { command }, title: 'Run command: ' + command });
          tried.push('bash:' + bash);
          const post = options.tools.find((t) => t.name === 'post_message');
          if (post) {
            const out = await post.handler(post.inputSchema.parse({ body: 'done' }), { ...options.toolContext, signal: runOpts.signal });
            tried.push('post:' + (out.isError ? 'refused' : 'ok'));
          }
          state().tried = [...(state().tried ?? []), tried.join(',')];
          if (prompt.includes('has been approved by a person')) {
            yield { type: 'message', text: 'Wykonano plan: ' + tried.join(',') };
            yield { type: 'done', result: 'Wykonano plan: ' + tried.join(','), status: 'succeeded' };
            return;
          }
          const version = prompt.includes('revision of the plan') ? 2 : 1;
          const plan = '# Plan v' + version + '\\n\\n1. Read the code\\n2. Fix the validation';
          const via = (state().planVia ?? (prompt.startsWith('plan-tool') ? 'tool' : prompt.startsWith('plan-exit') ? 'exit' : 'callback'));
          if (via === 'tool') {
            const t = options.tools.find((x) => x.name === 'submit_plan');
            await t.handler({ plan }, options.toolContext);
          } else if (via === 'exit') {
            await options.requestApproval({ tool: 'ExitPlanMode', input: { plan }, title: 'ExitPlanMode' });
          } else {
            await options.submitPlan(plan);
          }
          yield { type: 'message', text: 'Waiting for plan approval.' };
          yield { type: 'done', result: 'Waiting for plan approval.', status: 'succeeded' };
          return;
        }
        // PLQ-561 part 8: "Approve and finish": repeat the refused call twice (only the first is allowed once)
        const once = /tool \`([^\`]*)\` with the input (.*)\\.$/m.exec(prompt);
        if (once) {
          const results = [];
          for (let i = 0; i < 2; i++) results.push(await options.requestApproval({ tool: once[1], input: JSON.parse(once[2]), title: 'again ' + once[1] }));
          yield { type: 'message', text: JSON.stringify(results) };
          yield { type: 'done', result: JSON.stringify(results), status: 'succeeded' };
          return;
        }
        if (prompt === 'approve') {
          const ok = await options.requestApproval({ tool: 'Bash', input: { command: 'ls' }, title: 'Run command: ls' });
          yield { type: 'message', text: ok ? 'approved' : 'rejected' };
          yield { type: 'done', result: ok ? 'approved' : 'rejected', status: 'succeeded' };
          return;
        }
        if (prompt === 'wait') {
          await new Promise((resolve) => runOpts.signal?.addEventListener('abort', resolve));
          yield { type: 'done', result: null, status: 'cancelled' };
          return;
        }
        if (prompt === 'usage') {
          // two provider results in one run: tokens per turn, cost cumulative (like the CLI)
          yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 1, costUsd: 0.01 } };
          yield { type: 'message', text: 'pierwsza tura' };
          yield { type: 'usage', usage: { inputTokens: 50, outputTokens: 10, costUsd: 0.025 } };
          yield { type: 'done', result: 'done', status: 'succeeded' };
          return;
        }
        if (prompt === 'activity') {
          yield { type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: options.cwd + '/src/a.ts' } };
          yield { type: 'tool_result', id: 'r1', output: 'x', isError: false };
          yield { type: 'tool_use', id: 'r2', name: 'Read', input: { file_path: options.cwd + '/src/b.ts' } };
          yield { type: 'tool_result', id: 'r2', output: 'y', isError: false };
          yield { type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: options.cwd + '/src/pay.ts', old_string: 'a\\nb\\n', new_string: 'a\\nc\\nd\\n' } };
          yield { type: 'tool_result', id: 'e1', output: 'ok', isError: false };
          yield { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm test' } };
          yield { type: 'tool_result', id: 'b1', output: 'Tests  2 failed | 40 passed (42)', isError: true };
          yield { type: 'guard', guard: 'todo_continuation', message: 'Unfinished TODO (1)', count: 1 };
          yield { type: 'message', text: 'Fixed' };
          yield { type: 'done', result: 'Fixed', status: 'succeeded' };
          return;
        }
        if (prompt === 'long') {
          interrupted = false;
          for (let i = 0; i < 25; i++) {
            yield { type: 'tool_use', id: 's' + i, name: 'Read', input: { file_path: options.cwd + '/f' + i } };
            yield { type: 'tool_result', id: 's' + i, output: 'ok', isError: false };
            await new Promise((r) => setTimeout(r, 40));
            if (interrupted || runOpts.signal?.aborted) {
              yield { type: 'done', result: null, status: 'cancelled' };
              return;
            }
          }
          yield { type: 'message', text: 'Long work finished' };
          yield { type: 'done', result: 'Long work finished', status: 'succeeded' };
          return;
        }
        if (prompt === 'fail') {
          yield { type: 'error', message: 'Something went wrong' };
          yield { type: 'done', result: null, status: 'failed' };
          return;
        }
        yield { type: 'message', text: 'Hi! ' + prompt };
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 3 } };
        yield { type: 'done', result: 'Hi! ' + prompt, status: 'succeeded' };
      },
      interrupt: async () => { interrupted = true; },
      close: async () => {},
    };
  },
}));
`;

/**
 * Create a plugins dir with the fake provider (it can plan first, PLQ-433); returns the directory
 * for HIVE_PLUGINS_DIR. `withoutPlanMode` adds providers with the same code that cannot (Codex-like).
 */
export async function writeFakePlugins(opts: { withoutPlanMode?: string[] } = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'hive-agents-plugins-'));
  for (const slug of opts.withoutPlanMode ?? []) {
    const other = join(root, slug, '1.0.0');
    await mkdir(other, { recursive: true });
    await writeFile(join(other, 'manifest.json'), JSON.stringify({ kind: 'provider', slug, name: slug, version: '1.0.0', provider: { models: [{ id: 'sonnet', label: 'Sonnet' }] } }));
    await writeFile(join(other, 'index.ts'), SOURCE);
  }
  const dir = join(root, 'claude', '1.0.0');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'manifest.json'),
    JSON.stringify({
      kind: 'provider',
      slug: 'claude',
      name: 'Claude',
      version: '1.0.0',
      description: 'fake',
      changelog: [{ version: '1.0.0', notes: 'init' }],
      provider: {
        models: [
          { id: 'sonnet', label: 'Sonnet' },
          { id: 'opus', label: 'Opus' },
        ],
        planMode: true,
      },
    }),
  );
  await writeFile(join(dir, 'index.ts'), SOURCE);
  return root;
}

/** Add a newer version (same code): for the provider update test. */
export async function addFakeVersion(root: string, version: string): Promise<void> {
  const dir = join(root, 'claude', version);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ kind: 'provider', slug: 'claude', name: 'Claude', version, provider: { models: [{ id: 'sonnet', label: 'Sonnet' }] } }));
  await writeFile(join(dir, 'index.ts'), SOURCE);
}
