import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createSdkMcpServer, type Options, type Query } from '@anthropic-ai/claude-agent-sdk';
import type { AgentRunEvent } from '@hive/contracts';
import { defineTool, type ProviderSessionOptions, type ProviderUserContext } from '@hive/plugin-sdk';
import { UsageGate } from '../0.1.1/limits.ts';
import { SdkEventMapper } from '../0.1.1/sdk-events.ts';
import { ClaudeSession, toSdkTool, type QueryFn } from '../0.1.1/session.ts';

const log = { debug() {}, info() {}, warn() {}, error() {} };
const ctx: ProviderUserContext = { userId: 'u1', configDir: '/tmp/hive-none', log };

const assistant = (content: unknown[], extra: Record<string, unknown> = {}) => ({ type: 'assistant', session_id: 'sess-1', parent_tool_use_id: null, message: { content }, ...extra });
const result = (extra: Record<string, unknown>) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  session_id: 'sess-1',
  result: 'Gotowe',
  total_cost_usd: 0.01,
  usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 },
  ...extra,
});

describe('SdkEventMapper', () => {
  it('maps text, thinking, tools, results and rate limits', () => {
    const gate = new UsageGate();
    const m = new SdkEventMapper({ onRateLimit: (info) => ({ type: 'rate_limit', limits: gate.push('u', info)! }) });
    const events: AgentRunEvent[] = [
      { type: 'system', subtype: 'init', session_id: 'sess-1' },
      { type: 'stream_event', parent_tool_use_id: null, session_id: 'sess-1', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Cze' } } },
      assistant([
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: 'Cześć' },
        { type: 'tool_use', id: 't1', name: 'mcp__hive__search_knowledge', input: { query: 'x' } },
      ]),
      { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'wynik' }] }] } },
      assistant([{ type: 'text', text: 'ignored' }], { parent_tool_use_id: 'sub' }),
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.25, resetsAt: 1_900_000_000 } },
      result({}),
    ].flatMap((msg) => m.map(msg));
    expect(events.map((e) => e.type)).toEqual(['text_delta', 'message', 'thinking', 'tool_use', 'tool_result', 'rate_limit', 'usage']);
    expect(events[4]).toEqual({ type: 'tool_result', id: 't1', output: 'wynik', isError: false });
    expect(events[6]).toEqual({ type: 'usage', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1, costUsd: 0.01 } });
    expect(m).toMatchObject({ sessionId: 'sess-1', result: 'Gotowe', status: 'succeeded' });
  });

  it('reports assistant and result errors once', () => {
    const m = new SdkEventMapper();
    const evs = [assistant([{ type: 'text', text: 'Invalid API key' }], { error: 'authentication_failed' }), result({ subtype: 'error_during_execution', errors: ['x'] })].flatMap((x) => m.map(x));
    expect(evs.filter((e) => e.type === 'error')).toHaveLength(1);
    expect(m.status).toBe('failed');
    expect(m.error).toMatch(/AI accounts/);
    const t = new SdkEventMapper();
    t.map(result({ subtype: 'error_max_turns' }));
    expect(t.error).toMatch(/maximum number of steps/);
  });
});

describe('toSdkTool', () => {
  const tool = defineTool({
    name: 'add',
    description: 'adds',
    readOnly: true,
    inputSchema: z.object({ a: z.number(), b: z.number().default(1) }),
    handler: async ({ a, b }, c) => ({ content: { sum: a + b, org: c.orgId } }),
  });
  const sdk = toSdkTool(tool, () => ({ orgId: 'o1', actingUserId: 'u1' }));

  it('validates input, applies defaults and serialises output', async () => {
    expect(sdk.annotations).toEqual({ readOnlyHint: true });
    const ok = await sdk.handler({ a: 2 } as never, {});
    expect(JSON.parse((ok.content[0] as { text: string }).text)).toEqual({ sum: 3, org: 'o1' });
    const bad = await sdk.handler({ a: 'x' } as never, {});
    expect(bad.isError).toBe(true);
  });

  it('turns handler exceptions into tool errors', async () => {
    const boom = toSdkTool(defineTool({ name: 'boom', description: '', inputSchema: z.string(), handler: async () => Promise.reject(new Error('zepsute')) }), () => ({
      orgId: 'o',
      actingUserId: 'u',
    }));
    const res = await boom.handler({ input: 'x' } as never, {});
    expect(res).toMatchObject({ isError: true, content: [{ text: 'Tool error boom: zepsute' }] });
  });
});

function fakeQuery(script: (options: Options) => AsyncGenerator<unknown>): { fn: QueryFn; calls: Options[] } {
  const calls: Options[] = [];
  const fn: QueryFn = ({ options }) => {
    calls.push(options!);
    const gen = script(options!);
    return Object.assign(gen, { interrupt: async () => {}, close: () => {} }) as unknown as Query;
  };
  return { fn, calls };
}

async function collect(it: AsyncIterable<AgentRunEvent>): Promise<AgentRunEvent[]> {
  const out: AgentRunEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

const baseOptions = (over: Partial<ProviderSessionOptions> = {}): ProviderSessionOptions => ({
  cwd: '/tmp',
  systemPrompt: 'Jesteś agentem Hive5.',
  tools: [],
  toolContext: { orgId: 'o', actingUserId: 'u1' },
  permissionMode: 'ask_first',
  ...over,
});

describe('ClaudeSession', () => {
  it('runs a turn, asks for approval and resumes the session next turn', async () => {
    const approvals: string[] = [];
    const { fn, calls } = fakeQuery(async function* (options) {
      const decision = (await options.canUseTool!('Bash', { command: 'rm -rf build' }, { signal: new AbortController().signal } as never))!;
      yield assistant([{ type: 'text', text: decision.behavior === 'allow' ? 'zrobione' : 'odmowa' }]);
      yield result({ result: decision.behavior });
    });
    const session = new ClaudeSession(ctx, baseOptions({ requestApproval: async (r) => (approvals.push(r.title), true) }), { bin: '/bin/true', gate: new UsageGate(), query: fn, createSdkMcpServer });
    const events = await collect(session.run('zrób coś'));
    expect(approvals).toEqual(['Run command: rm -rf build']);
    expect(events.at(-1)).toEqual({ type: 'done', result: 'allow', status: 'succeeded' });
    expect(session.id).toBe('sess-1');
    expect(calls[0]).toMatchObject({ cwd: '/tmp', permissionMode: 'default', systemPrompt: { type: 'preset', append: 'Jesteś agentem Hive5.' } });
    expect(calls[0]!.env!['CLAUDE_CONFIG_DIR']).toBe('/tmp/hive-none');

    await collect(session.run('dalej'));
    expect(calls[1]!.resume).toBe('sess-1');
  });

  it('denies writes in read-only mode without asking and maps thrown errors', async () => {
    let asked = false;
    const { fn, calls } = fakeQuery(async function* (options) {
      const d = (await options.canUseTool!('Write', { file_path: 'a' }, { signal: new AbortController().signal } as never))!;
      yield assistant([{ type: 'text', text: d.behavior }]);
      throw new Error('CLI crashed');
    });
    const session = new ClaudeSession(ctx, baseOptions({ permissionMode: 'read_only', requestApproval: async () => (asked = true) }), {
      bin: '/bin/true',
      gate: new UsageGate(),
      query: fn,
      createSdkMcpServer,
    });
    const events = await collect(session.run('x'));
    expect(asked).toBe(false);
    expect(calls[0]!.disallowedTools).toContain('Write');
    expect(events.find((e) => e.type === 'message')).toEqual({ type: 'message', text: 'deny' });
    expect(events.find((e) => e.type === 'error')).toEqual({ type: 'error', message: 'Claude error: CLI crashed' });
    expect(events.at(-1)).toMatchObject({ type: 'done', status: 'failed' });
  });

  it('reports cancellation when interrupted', async () => {
    const { fn } = fakeQuery(async function* (options) {
      yield assistant([{ type: 'text', text: 'start' }]);
      await new Promise((r) => options.abortController!.signal.addEventListener('abort', r));
      throw new Error('aborted');
    });
    const session = new ClaudeSession(ctx, baseOptions(), { bin: '/bin/true', gate: new UsageGate(), query: fn, createSdkMcpServer });
    const ac = new AbortController();
    const p = collect(session.run('x', { signal: ac.signal }));
    setTimeout(() => ac.abort(), 20);
    const events = await p;
    expect(events.at(-1)).toMatchObject({ type: 'done', status: 'cancelled' });
  });
});
