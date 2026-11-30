import { describe, expect, it } from 'vitest';
import type { HookCallbackMatcher, HookEvent, HookInput, Options, Query } from '@anthropic-ai/claude-agent-sdk';
import type { AgentRunEvent } from '@hive/contracts';
import type { ProviderSessionOptions, ProviderUserContext } from '@hive/plugin-sdk';
import { GuardController, parseGuardSpec, REPLY_MESSAGE, type GuardEvent, type GuardSpec } from '../guards.ts';
import { UsageGate } from '../limits.ts';
import { buildQueryOptions, ClaudeSession, type QueryFn } from '../session.ts';

/** Claude provider 1.7.0: guard hooks (Hive5 PLAN §15.1 p.4) driven by a fake Agent SDK query. */

const log = { debug() {}, info() {}, warn() {}, error() {} };
const ctx: ProviderUserContext = { userId: 'u1', configDir: '/tmp/hive-none', log };
const SPEC: GuardSpec = { todoContinuation: { enabled: true, maxPerPrompt: 3 }, replyGuard: true, reinject: { enabled: true, context: '## Prompt\nFix the payments\n\n## Acceptance criteria\n- tests green' } };

const base = (guards?: unknown): ProviderSessionOptions =>
  ({ cwd: '/tmp/ws', systemPrompt: '', tools: [], toolContext: { orgId: 'o', actingUserId: 'u1' }, permissionMode: 'full', ...(guards ? { guards } : {}) }) as ProviderSessionOptions;

type Hooks = Partial<Record<HookEvent, HookCallbackMatcher[]>>;

async function fire(hooks: Hooks, event: HookEvent, input: Record<string, unknown>): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (const m of hooks[event] ?? []) {
    for (const h of m.hooks) out.push((await h({ hook_event_name: event, session_id: 's', transcript_path: '/t', cwd: '/tmp/ws', ...input } as HookInput, undefined, { signal: new AbortController().signal })) as Record<string, unknown>);
  }
  return out;
}

const blocked = (outs: Record<string, unknown>[]) => outs.find((o) => o['decision'] === 'block') as { decision: 'block'; reason: string } | undefined;

describe('parseGuardSpec', () => {
  it('accepts the server spec and rejects garbage', () => {
    expect(parseGuardSpec(SPEC)).toEqual(SPEC);
    expect(parseGuardSpec(null)).toBeNull();
    expect(parseGuardSpec({ todoContinuation: { enabled: true, maxPerPrompt: 99 } })).toMatchObject({ todoContinuation: { enabled: true, maxPerPrompt: 10 }, replyGuard: false, reinject: { enabled: false } });
    expect(parseGuardSpec({ todoContinuation: { enabled: true, maxPerPrompt: 0 } })?.todoContinuation.enabled).toBe(false);
  });
});

describe('GuardController', () => {
  it('sends the agent back while TODOs are open - at most maxPerPrompt times per prompt', async () => {
    const events: GuardEvent[] = [];
    const g = new GuardController(SPEC, (e) => events.push(e));
    const hooks = g.hooks();
    await fire(hooks, 'PostToolUse', { tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'Fix the validation', status: 'completed' }, { content: 'Add tests', status: 'in_progress' }] }, tool_response: {} });
    for (let i = 1; i <= 3; i++) {
      const b = blocked(await fire(hooks, 'Stop', { stop_hook_active: i > 1, last_assistant_message: 'Gotowe' }));
      expect(b?.reason).toContain('- [ ] Add tests (in progress)');
      expect(b?.reason).not.toContain('Fix the validation');
    }
    // the 4th stop in the same prompt is let through
    expect(blocked(await fire(hooks, 'Stop', { stop_hook_active: true, last_assistant_message: 'Gotowe' }))).toBeUndefined();
    expect(events.map((e) => [e.guard, e.count])).toEqual([
      ['todo_continuation', 1],
      ['todo_continuation', 2],
      ['todo_continuation', 3],
    ]);
    // a new prompt resets the counter
    await fire(hooks, 'UserPromptSubmit', { prompt: 'dalej' });
    expect(blocked(await fire(hooks, 'Stop', { stop_hook_active: false, last_assistant_message: 'x' }))).toBeDefined();
    // finishing the list lets the agent stop
    await fire(hooks, 'PostToolUse', { tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'Add tests', status: 'completed' }] }, tool_response: {} });
    expect(blocked(await fire(hooks, 'Stop', { stop_hook_active: true, last_assistant_message: 'x' }))).toBeUndefined();
  });

  it('tracks the Task* tools of newer Claude Code versions', async () => {
    const g = new GuardController(SPEC, () => {});
    const hooks = g.hooks();
    await fire(hooks, 'TaskCreated', { task_id: '1', task_subject: 'Database migration' });
    await fire(hooks, 'PostToolUse', { tool_name: 'TaskCreate', tool_input: { subject: 'Deploy' }, tool_response: { task: { id: '2', subject: 'Deploy' } } });
    expect(g.openTodos().map((t) => t.content)).toEqual(['Database migration', 'Deploy']);
    await fire(hooks, 'TaskCompleted', { task_id: '1', task_subject: 'Database migration' });
    await fire(hooks, 'PostToolUse', { tool_name: 'TaskUpdate', tool_input: { taskId: '2', status: 'completed' }, tool_response: {} });
    expect(g.openTodos()).toEqual([]);
  });

  it('reply guard: a chat turn cannot end without an answer (post_message counts)', async () => {
    const events: GuardEvent[] = [];
    const g = new GuardController({ ...SPEC, todoContinuation: { enabled: false, maxPerPrompt: 3 } }, (e) => events.push(e));
    const hooks = g.hooks();
    expect(blocked(await fire(hooks, 'Stop', { stop_hook_active: false, last_assistant_message: '' }))?.reason).toBe(REPLY_MESSAGE);
    expect(blocked(await fire(hooks, 'Stop', { stop_hook_active: true, last_assistant_message: '  ' }))).toBeDefined();
    // bounded: never loops forever
    expect(blocked(await fire(hooks, 'Stop', { stop_hook_active: true }))).toBeUndefined();
    expect(events.map((e) => e.guard)).toEqual(['reply_guard', 'reply_guard']);
    g.newPrompt();
    await fire(hooks, 'PostToolUse', { tool_name: 'mcp__hive__post_message', tool_input: { body: 'Zrobione' }, tool_response: {} });
    expect(blocked(await fire(hooks, 'Stop', { stop_hook_active: false, last_assistant_message: '' }))).toBeUndefined();
    // runs not started from chat have no reply guard
    const quiet = new GuardController({ ...SPEC, replyGuard: false }, () => {});
    expect(quiet.stop('')).toEqual({ block: false });
  });

  it('re-injects the task, criteria and TODO state after compaction', async () => {
    const events: GuardEvent[] = [];
    const g = new GuardController(SPEC, (e) => events.push(e));
    const hooks = g.hooks();
    await fire(hooks, 'PostToolUse', { tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'Add tests', status: 'pending' }] }, tool_response: {} });
    expect(await fire(hooks, 'SessionStart', { source: 'startup' })).toEqual([{}]);
    const [out] = await fire(hooks, 'SessionStart', { source: 'compact' });
    const text = (out?.['hookSpecificOutput'] as { additionalContext: string }).additionalContext;
    expect(text).toContain('The conversation context was compacted');
    expect(text).toContain('Fix the payments');
    expect(text).toContain('## Acceptance criteria');
    expect(text).toContain('- [ ] Add tests');
    expect(events.at(-1)?.guard).toBe('compact_reinject');
  });
});

describe('ClaudeSession with guards (fake SDK query)', () => {
  /** a scripted query: drives the hooks like the CLI does and records what they answered */
  function fakeQuery(script: (hooks: Hooks, emit: (m: unknown) => void) => Promise<void>): { query: QueryFn; options: Options[] } {
    const seen: Options[] = [];
    const query: QueryFn = ({ options }) => {
      seen.push(options!);
      const queue: unknown[] = [];
      let done = false;
      let wake: (() => void) | null = null;
      const emit = (m: unknown) => {
        queue.push(m);
        wake?.();
      };
      void script(options!.hooks ?? {}, emit).finally(() => {
        done = true;
        wake?.();
      });
      const it = (async function* () {
        while (true) {
          if (queue.length) {
            yield queue.shift() as never;
            continue;
          }
          if (done) return;
          await new Promise<void>((r) => (wake = r));
          wake = null;
        }
      })();
      return Object.assign(it, { interrupt: async () => {}, close: () => {} }) as unknown as Query;
    };
    return { query, options: seen };
  }

  const assistant = (content: unknown[]) => ({ type: 'assistant', session_id: 'sess', parent_tool_use_id: null, message: { content } });
  const result = { type: 'result', subtype: 'success', is_error: false, session_id: 'sess', result: 'Gotowe', total_cost_usd: 0.02, usage: { input_tokens: 10, output_tokens: 5 } };

  it('installs the hooks, continues on open TODOs and reports guard events in the stream', async () => {
    const decisions: (string | undefined)[] = [];
    const { query, options } = fakeQuery(async (hooks, emit) => {
      emit(assistant([{ type: 'tool_use', id: 't1', name: 'TodoWrite', input: { todos: [{ content: 'Step 1', status: 'pending' }] } }]));
      await fire(hooks, 'PostToolUse', { tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'Step 1', status: 'pending' }] }, tool_response: {} });
      emit(assistant([{ type: 'text', text: 'Koniec?' }]));
      decisions.push(blocked(await fire(hooks, 'Stop', { stop_hook_active: false, last_assistant_message: 'Koniec?' }))?.decision);
      await fire(hooks, 'PostToolUse', { tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'Step 1', status: 'completed' }] }, tool_response: {} });
      emit(assistant([{ type: 'text', text: 'Zrobione' }]));
      decisions.push(blocked(await fire(hooks, 'Stop', { stop_hook_active: true, last_assistant_message: 'Zrobione' }))?.decision);
      emit(result);
    });
    const session = new ClaudeSession(ctx, base(SPEC), { bin: 'claude', gate: new UsageGate(), query });
    const events: AgentRunEvent[] = [];
    for await (const e of session.run('Fix the payments')) events.push(e);
    expect(decisions).toEqual(['block', undefined]);
    expect(Object.keys(options[0]!.hooks ?? {})).toEqual(expect.arrayContaining(['PreToolUse', 'PostToolUse', 'Stop', 'SessionStart', 'UserPromptSubmit']));
    const guard = events.filter((e) => (e as { type: string }).type === 'guard') as unknown as GuardEvent[];
    expect(guard).toEqual([expect.objectContaining({ guard: 'todo_continuation', count: 1 })]);
    expect(events.at(-1)).toMatchObject({ type: 'done', status: 'succeeded', result: 'Gotowe' });
  });

  it('without a guard spec only the sandbox hook is installed (older servers)', () => {
    const opts = buildQueryOptions(ctx, base(), { bin: 'claude' }, { abortController: new AbortController(), resume: null, toolContext: () => ({ orgId: 'o', actingUserId: 'u1' }) });
    expect(Object.keys(opts.hooks ?? {})).toEqual(['PreToolUse']);
  });
});
