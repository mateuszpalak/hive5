import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { decisionChoiceOptions, type Decision } from '@hive/contracts';
import { EXIT, runCli } from './hive.ts';

/** `hive ask` against a fake Hive5 server (real HTTP on 127.0.0.1, no network). */

interface Seen {
  method: string;
  url: string;
  auth: string | undefined;
  body: unknown;
}

let server: Server;
let base = '';
const seen: Seen[] = [];
/** what the fake server does with the n-th request */
let script: ((req: Seen) => { status: number; body: unknown }) | null = null;

const decision = (extra: Partial<Decision> = {}): Decision => ({
  id: 'd1',
  orgId: 'o1',
  status: 'pending',
  question: 'Run the migration on prod?',
  options: decisionChoiceOptions([]),
  allowFreeText: false,
  context: null,
  channelId: 'c1',
  messageId: 'm1',
  link: '/chat/c1?message=m1',
  addressedTo: { id: 'u2', name: 'Bob Nowak' },
  askedBy: { kind: 'user', id: 'u1', name: 'Ala' },
  via: 'token',
  expiresAt: '2026-11-29T10:00:00.000Z',
  createdAt: '2026-11-29T09:00:00.000Z',
  answer: null,
  ...extra,
});

const answered = decision({ status: 'answered', answer: { key: 'A', label: 'Yes', text: null, answeredBy: { id: 'u2', name: 'Bob Nowak' }, answeredAt: '2026-11-29T09:05:00.000Z' } });

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : null;
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const entry: Seen = { method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body: await readBody(req) };
    seen.push(entry);
    const out = script?.(entry) ?? { status: 500, body: { error: { message: 'no script' } } };
    res.writeHead(out.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out.body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  seen.length = 0;
  script = null;
});

async function cli(args: string[], env: Record<string, string> = { HIVE_URL: base, HIVE_TOKEN: 'hive_dec_test' }) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, { env, fetch, out: (t) => out.push(t), err: (t) => err.push(t), sleep: async () => {} });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('hive ask', () => {
  it('asks and, with --wait, long-polls until the answer; exit 0 and the answer on stdout', async () => {
    let polls = 0;
    script = (r) => (r.method === 'POST' ? { status: 201, body: { decision: decision() } } : { status: 200, body: { decision: ++polls < 3 ? decision() : answered } });
    const res = await cli(['ask', 'Run the migration on prod?', '--option', 'Yes', '--option', 'No', '--recommended', 'Yes', '--to', '@bob', '--channel', '#deploy', '--timeout', '10m', '--wait']);
    expect(res.code).toBe(EXIT.answered);
    expect(res.out).toBe('Yes');
    expect(res.err).toContain('Bob Nowak');
    const post = seen[0]!;
    expect(post).toMatchObject({ method: 'POST', url: '/api/chat/decisions', auth: 'Bearer hive_dec_test' });
    expect(post.body).toMatchObject({
      question: 'Run the migration on prod?',
      options: [{ label: 'Yes', recommended: true }, { label: 'No' }],
      to: '@bob',
      channel: '#deploy',
      timeoutSeconds: 600,
      allowFreeText: false,
    });
    expect(typeof (post.body as { key: unknown }).key).toBe('string');
    expect(seen.slice(1).map((s) => s.url)).toEqual(Array(3).fill('/api/chat/decisions/d1?wait=25'));
  });

  it('exit 2 when the time runs out; --json prints the outcome', async () => {
    script = (r) => (r.method === 'POST' ? { status: 201, body: { decision: decision() } } : { status: 200, body: { decision: decision({ status: 'expired' }) } });
    const res = await cli(['ask', 'Run it?', '--wait', '--json']);
    expect(res.code).toBe(EXIT.timedOut);
    expect(JSON.parse(res.out)).toEqual({ status: 'timed_out', decision_id: 'd1', expires_at: '2026-11-29T10:00:00.000Z' });
  });

  it('without --wait prints the id and link and exits 0', async () => {
    script = () => ({ status: 201, body: { decision: decision() } });
    const res = await cli(['ask', 'Run it?']);
    expect(res.code).toBe(0);
    expect(res.out).toBe(`d1\t${base}/chat/c1?message=m1`);
    expect(seen).toHaveLength(1);
  });

  it('retries a failed POST with the same idempotency key', async () => {
    let n = 0;
    script = () => (++n === 1 ? { status: 503, body: { error: { message: 'busy' } } } : { status: 201, body: { decision: answered } });
    const res = await cli(['ask', 'Run it?', '--key', 'deploy-42', '--json']);
    expect(res.code).toBe(0);
    expect(seen.map((s) => (s.body as { key: string }).key)).toEqual(['deploy-42', 'deploy-42']);
    expect(JSON.parse(res.out)).toMatchObject({ status: 'answered', choice: 'Yes', answered_by: { name: 'Bob Nowak' } });
  });

  it('exit 1 on errors: server refusal, bad input, missing config, unexpected responses', async () => {
    script = () => ({ status: 403, body: { error: { message: 'This token can only ask on its own channel' } } });
    expect(await cli(['ask', 'X?', '--channel', '#other'])).toMatchObject({ code: EXIT.error, err: 'Error 403: This token can only ask on its own channel' });
    expect((await cli(['ask', 'X?', '--timeout', '5s'])).code).toBe(EXIT.error);
    expect((await cli(['ask'])).code).toBe(EXIT.error);
    expect((await cli(['ask', 'X?'], { HIVE_URL: base })).err).toContain('HIVE_TOKEN');
    expect((await cli(['ask', 'X?'], { HIVE_TOKEN: 't' })).err).toContain('HIVE_URL');
    expect((await cli(['frobnicate'])).code).toBe(EXIT.error);
    script = () => ({ status: 200, body: { hello: 'world' } });
    expect((await cli(['ask', 'X?'])).err).toContain('unexpected');
    // the token never goes on argv: there is no --token flag
    expect((await cli(['ask', 'X?', '--token', 'hive_dec_x'])).code).toBe(EXIT.error);
  });
});
