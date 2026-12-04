/**
 * End-to-end smoke test of a running Hive5 server (HTTP + WebSocket, optionally the UI in Chrome).
 *
 *   node scripts/e2e-smoke.ts                       # against http://127.0.0.1:3560
 *   HIVE_URL=http://127.0.0.1:3571 node scripts/e2e-smoke.ts
 *   node scripts/e2e-smoke.ts --screenshots /tmp/hive-shots   # + Playwright (headless Chrome)
 *
 * Requirements: the server runs with ALLOW_DEV_LOGIN=1 and the first dev user of the script
 * (SMOKE_ADMIN, default ala@smoke.test) is an owner/admin of the org, i.e. run it against a
 * fresh database. Agent steps run without a connected Claude account: since PLQ-414 (D9) a
 * workflow agent step then waits as `blocked` with `payerBlocked: no_account` (no fallback to
 * another account); the workflow part completes the step by hand and approves the first gate,
 * after which the next agent step waits on the payer the same way.
 *
 * Parts that cannot run against the server are printed as "– … skipped (reason)" and counted
 * as skipped, never as passed.
 *
 * v2 parts (each can be skipped, see the env below):
 * - chat attachments: upload (text + PNG), post, download with channel permission, outsider
 *   denied, signed link, search by file content, files list;
 * - semantic knowledge search: status, a document found by meaning (mode=semantic) or a clean
 *   full-text fallback when the model is off / not ready (SMOKE_SEMANTIC_WAIT_MS, default 120 s);
 * - A2A: a fake v0.3 peer served by this script (127.0.0.1, random port) registered as a remote
 *   agent (test message, chat @mention answered in the thread), a Hive5 agent published with its
 *   Agent Card fetched over HTTP with a personal API token. The server blocks private targets of
 *   remote agents (SSRF guard): start the test server with HIVE_A2A_ALLOWED_PRIVATE_HOSTS=127.0.0.1
 *   (or set SMOKE_PEER_HOST to a public address of this machine); otherwise the remote agent
 *   checks are skipped with that hint and only the published agent card is checked;
 * - dashboard (PLAN §14) and a team handoff request (PLAN §5a) between two users;
 * - device runner: `hive5-core pair` (device code approved through the API), `hive5-core runner`
 *   with that token, one agent turn and one ask-first tool approval round trip on the device.
 *   SMOKE_HIVE5_CORE_BIN (default crates/hive5-core/target/{release,debug}/hive5-core; skipped when
 *   missing), SMOKE_CLAUDE = path of the Claude CLI for the device (default: the crate's fake
 *   CLI, tests/fake_claude.py; `claude` = the real local Claude Code login, uses 2 real turns).
 *   With the fake CLI the device also checks the permission decisions on real tool calls: a
 *   "Always allow" rule created from an approval (D25), autonomy Auto (D32), a stop rule that
 *   waits for a person even with Full (D33) and a read-only plan-first run (D35), and "Decide and
 *   report" (D57): the fake CLI calls request_decision / ask_choices through the run-scoped MCP, the
 *   recommended options are recorded and reported (Inbox "Agent decisions"), "OK, keep it",
 *   "Change to" (revision turn paid by the clicker, a second click 409), a flow budget park with
 *   "Continue", a workflow decision point that takes the recommended edge and its "Change to"
 *   revision run, and a personal API token refused (403).
 *
 * v3 parts (PLAN §15.1):
 * - reminders: create → fired (due) with a `reminder` notification; start the server with
 *   HIVE_CHAT_REMINDER_TICK_MS=1000 (default tick 20 s, the check waits up to 45 s);
 * - temporary channel archived after its TTL: needs SMOKE_DATABASE_URL (the dev instance's
 *   database, never production) to shift the channel's last activity 2 days back, and
 *   HIVE_CHAT_TTL_SWEEP_MS=1000 (skipped without SMOKE_DATABASE_URL);
 * - thread follow + "Also send to the channel", agent invocation policy refusal, `!stop`, gate rules
 *   card (blocked until met, an agent opinion never counts), channel from a template with its
 *   canvas, canvas conflict (409), inbox items (preview features switched on for the users).
 *
 * Agent governance (API level, no Claude account needed): consent rules (Permission rules, D25), stop
 * rules (Stop rules, D33: built-ins, admin-only custom rules), autonomy levels (D32: own
 * level, no org-wide Full, "for everyone" only by admins), plan-first (D35: conversation and agent
 * defaults) and decision requests (D30: decision token, first answer wins, the token is no session).
 *
 * D60 (PLQ-578): the mode of the server decides what agent steps expect (`GET /api/agents/runtime`;
 * SMOKE_SERVER_RUNTIME=on|off fails on a mismatch). Without HIVE_LEGACY_SERVER_RUNTIME (the default)
 * the device part also checks "agents only on devices": the device's provider login report, a chat
 * run on the device, a webhook-started workflow on the author's device with the network restriction
 * forced, a code result reviewed and accepted on the device (mapped repository + bare origin), a
 * person without a device blocked at once, and an offline device: wait with a deadline, then
 * `no_runner` (the deadline is moved through SMOKE_DATABASE_URL; start the server with
 * HIVE_LIMIT_PAUSE_SWEEP_MS=1000).
 *
 * Exit code 0 = all checks passed. Every check prints one line.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const BASE = (process.env['HIVE_URL'] ?? 'http://127.0.0.1:3560').replace(/\/+$/, '');
const ADMIN_EMAIL = process.env['SMOKE_ADMIN'] ?? 'ala@smoke.test';
const MEMBER_EMAIL = process.env['SMOKE_MEMBER'] ?? 'bartek@smoke.test';
const OUTSIDER_EMAIL = process.env['SMOKE_OUTSIDER'] ?? 'cezary@smoke.test';
const shotsIdx = process.argv.indexOf('--screenshots');
const SHOTS_DIR = shotsIdx > 0 ? process.argv[shotsIdx + 1] : undefined;
const RUN = Date.now().toString(36);
/** extra pages for the UI screenshots, filled while the scenario runs */
const pages: [string, string][] = [];

// ---------------------------------------------------------------------------------------------
// tiny helpers
// ---------------------------------------------------------------------------------------------

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let failures = 0;
let passed = 0;
let skipped = 0;
/** D60: the server runs agents itself (the transitional mode, HIVE_LEGACY_SERVER_RUNTIME=1) */
let SERVER_AGENTS = false;

function ok(name: string, detail = ''): void {
  passed++;
  console.log(`  ✓ ${name}${detail ? `: ${detail}` : ''}`);
}

function fail(name: string, err: unknown): void {
  failures++;
  console.log(`  ✗ ${name}: ${err instanceof Error ? err.message : String(err)}`);
}

/** A part that cannot run against this server: printed with the reason, counted apart from passes. */
function skip(name: string, reason: string): void {
  skipped++;
  console.log(`  – ${name}: skipped (${reason})`);
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

async function check<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    const res = await fn();
    ok(name, typeof res === 'string' ? res : '');
    return res;
  } catch (err) {
    fail(name, err);
    return undefined;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const env = (name: string): string | undefined => process.env[name]?.trim() || undefined;

async function waitUntil<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 15_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < until) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      last = err;
    }
    await sleep(250);
  }
  throw new Error(`timeout: ${what}${last instanceof Error ? ` (${last.message})` : ''}`);
}

class Client {
  token = '';
  user: Json = {};
  orgId = '';
  events: { type: string; payload: Json }[] = [];
  ws: WebSocket | null = null;

  readonly email: string;
  readonly name: string;

  constructor(email: string, name: string) {
    this.email = email;
    this.name = name;
  }

  async login(): Promise<void> {
    const res = await fetch(`${BASE}/auth/dev-login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: this.email, name: this.name, client: 'desktop' }),
    });
    assert(res.ok, `dev-login ${this.email}: HTTP ${res.status} (does the server have ALLOW_DEV_LOGIN=1?)`);
    const body = (await res.json()) as Json;
    this.token = body['token'];
    this.user = body['user'];
    const me = await this.get('/api/me');
    this.orgId = me['orgs']?.[0]?.id ?? '';
    assert(this.orgId, 'user has no org');
  }

  async req(method: string, path: string, body?: unknown, expect?: number): Promise<Json> {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(this.orgId ? { 'x-hive-org': this.orgId } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    const json = text ? (JSON.parse(text) as Json) : {};
    if (expect !== undefined ? res.status !== expect : !res.ok) {
      throw new Error(`${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
    }
    return json;
  }

  /** multipart upload (field `file`) */
  async upload(path: string, file: { name: string; type: string; data: Uint8Array | string }, fields: Record<string, string> = {}, expect = 201): Promise<Json> {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append('file', new Blob([typeof file.data === 'string' ? file.data : Buffer.from(file.data)], { type: file.type }), file.name);
    const res = await fetch(`${BASE}${path}`, { method: 'POST', headers: { authorization: `Bearer ${this.token}`, ...(this.orgId ? { 'x-hive-org': this.orgId } : {}) }, body: form });
    const text = await res.text();
    if (res.status !== expect) throw new Error(`POST ${path} → ${res.status}: ${text.slice(0, 300)}`);
    return text ? (JSON.parse(text) as Json) : {};
  }

  /** raw GET with this user's token (downloads) */
  raw(path: string, init: RequestInit = {}): Promise<Response> {
    return fetch(path.startsWith('http') ? path : `${BASE}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${this.token}`, ...(this.orgId ? { 'x-hive-org': this.orgId } : {}), ...(init.headers ?? {}) },
    });
  }

  get = (p: string, expect?: number) => this.req('GET', p, undefined, expect);
  post = (p: string, b: unknown = {}, expect?: number) => this.req('POST', p, b, expect);
  patch = (p: string, b: unknown, expect?: number) => this.req('PATCH', p, b, expect);
  put = (p: string, b: unknown, expect?: number) => this.req('PUT', p, b, expect);
  del = (p: string, expect?: number) => this.req('DELETE', p, undefined, expect);

  async connect(): Promise<void> {
    const url = `${BASE.replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(this.token)}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS hello timeout')), 5000);
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data)) as Json;
        if (msg['t'] === 'hello') {
          clearTimeout(timer);
          resolve();
        } else if (msg['t'] === 'event') this.events.push({ type: msg['type'], payload: msg['payload'] });
      });
      ws.addEventListener('error', () => reject(new Error('WS error')));
    });
  }

  send(frame: Json): void {
    this.ws?.send(JSON.stringify(frame));
  }

  waitEvent(type: string, pred: (p: Json) => boolean = () => true, timeoutMs = 8000): Promise<Json> {
    return waitUntil(`WS ${type} for ${this.name}`, async () => this.events.find((e) => e.type === type && pred(e.payload))?.payload, timeoutMs);
  }

  close(): void {
    this.ws?.close();
  }
}

/** POST /mcp (streamable HTTP, stateless): returns the JSON-RPC result. */
async function mcp(token: string, orgId: string, method: string, params: Json, id = 1): Promise<Json> {
  const res = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'x-hive-org': orgId,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const text = await res.text();
  assert(res.ok, `/mcp ${method} → ${res.status}: ${text.slice(0, 300)}`);
  // either plain JSON or an SSE stream with `data:` lines
  const payload = text.trim().startsWith('{')
    ? text
    : (text
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .pop() ?? '{}');
  const msg = JSON.parse(payload) as Json;
  assert(!msg['error'], `/mcp ${method}: ${JSON.stringify(msg['error'])}`);
  return msg['result'];
}

// ---------------------------------------------------------------------------------------------
// scenario
// ---------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  console.log(`Hive5 smoke test → ${BASE} (run ${RUN})`);

  const health = await (await fetch(`${BASE}/api/health`)).json().catch(() => null);
  assert(health && (health as Json)['ok'], `server not healthy at ${BASE}`);
  ok('health');

  const ala = new Client(ADMIN_EMAIL, 'Ala Smoke');
  const bartek = new Client(MEMBER_EMAIL, 'Bartek Smoke');
  const cezary = new Client(OUTSIDER_EMAIL, 'Cezary Smoke');
  await ala.login();
  await bartek.login();
  await cezary.login();
  const role = (await ala.get('/api/me'))['orgs'][0]['role'];
  assert(role === 'owner' || role === 'admin', `${ADMIN_EMAIL} must be an org admin (is ${role}); use a fresh database`);
  ok('dev login (3 users)', `${ala.name} = ${role}`);

  // D60 (PLQ-578): the server runtime is off unless the server runs with HIVE_LEGACY_SERVER_RUNTIME=1
  const runtime = await ala.get('/api/agents/runtime');
  SERVER_AGENTS = runtime['serverAgents'] === true;
  const wanted = env('SMOKE_SERVER_RUNTIME');
  assert(!wanted || wanted === (SERVER_AGENTS ? 'on' : 'off'), `SMOKE_SERVER_RUNTIME=${wanted} but the server runtime is ${SERVER_AGENTS ? 'on (HIVE_LEGACY_SERVER_RUNTIME=1)' : 'off'}`);
  ok('server runtime (D60)', SERVER_AGENTS ? 'on: transitional mode, HIVE_LEGACY_SERVER_RUNTIME=1' : 'off: agents run only on devices');

  await ala.connect();
  await bartek.connect();
  ok('websocket connected (2 users)');

  const project = (await ala.post('/api/projects', { name: `Smoke ${RUN}`, slug: `smoke-${RUN}`, description: 'e2e test project' }, 201))['project'] as Json;
  ok('create project', project['slug']);

  // ---- chat: public channel ---------------------------------------------------------------
  let rootId = '';
  const pub = await check('public channel + realtime messages + thread', async () => {
    const { channel } = await ala.post('/api/chat/channels', { name: `smoke-${RUN}`, kind: 'public', projectId: project['id'] }, 201);
    await bartek.post(`/api/chat/channels/${channel.id}/join`);
    const body = `Google sign-in does not work in the desktop app (${RUN})`;
    const { message } = await ala.post(`/api/chat/channels/${channel.id}/messages`, { body }, 201);
    rootId = message.id;
    await bartek.waitEvent('chat.message.created', (p) => p['message']?.id === message.id);
    const { message: reply } = await bartek.post(`/api/chat/channels/${channel.id}/messages`, { body: 'Confirmed: error 500 after the redirect', threadId: message.id }, 201);
    await ala.waitEvent('chat.message.created', (p) => p['message']?.id === reply.id);
    bartek.send({ t: 'typing', channelId: channel.id, threadId: null });
    const thread = await ala.get(`/api/chat/messages/${message.id}/thread`);
    assert(thread['replies']?.length === 1, 'thread should have one reply');
    return `#${channel.name}`;
  });

  // ---- chat: private channel --------------------------------------------------------------
  await check('private channel (member sees, outsider does not)', async () => {
    const { channel } = await ala.post('/api/chat/channels', { name: `tajny-${RUN}`, kind: 'private', members: [{ kind: 'user', id: bartek.user['id'] }] }, 201);
    const { message } = await ala.post(`/api/chat/channels/${channel.id}/messages`, { body: 'Just for us' }, 201);
    await bartek.waitEvent('chat.message.created', (p) => p['message']?.id === message.id);
    await cezary.get(`/api/chat/channels/${channel.id}/messages`, 404);
    const browse = await cezary.get('/api/chat/channels/browse');
    assert(!JSON.stringify(browse).includes(channel.id), 'outsider can see the private channel in browse');
    return `#${channel.name}`;
  });

  // ---- chat: DM ---------------------------------------------------------------------------
  await check('direct message realtime', async () => {
    const { channel } = await ala.post('/api/chat/dms', { members: [{ kind: 'user', id: bartek.user['id'] }] }, 201);
    const { message } = await ala.post(`/api/chat/channels/${channel.id}/messages`, { body: `Hi Bartek (${RUN})` }, 201);
    await bartek.waitEvent('chat.message.created', (p) => p['message']?.id === message.id);
    const again = await ala.post('/api/chat/dms', { members: [{ kind: 'user', id: bartek.user['id'] }] }, 201);
    assert(again['channel'].id === channel.id, 'DM should be unique per member set');
    return channel.kind;
  });

  // ---- task from thread -------------------------------------------------------------------
  let task: Json | undefined;
  if (pub && rootId) {
    task = await check('task from thread keeps the transcript', async () => {
      const { task: t } = await bartek.post(`/api/chat/messages/${rootId}/task`, { projectId: project['id'], includeThread: true }, 201);
      const transcript = String(t.context?.conversation?.transcript ?? '');
      assert(transcript.includes('Google sign-in') && transcript.includes('error 500'), `transcript missing messages: ${transcript.slice(0, 200)}`);
      assert(
        t.links?.some((l: Json) => l['kind'] === 'message'),
        'task should link back to the message',
      );
      return t;
    });
    if (task) ok('  task', `#${task['number']} ${task['title']}`);
  }

  // ---- kanban move ------------------------------------------------------------------------
  if (task) {
    await check('kanban move (realtime to other user)', async () => {
      const { task: moved } = await ala.post(`/api/tasks/${task!['id']}/move`, { status: 'in_progress', index: 0 });
      assert(moved.status === 'in_progress', 'status not changed');
      await bartek.waitEvent('task.updated', (p) => p['task']?.id === task!['id'] && p['task']?.status === 'in_progress');
      const board = await bartek.get(`/api/tasks/projects/${project['id']}/board`);
      assert(
        board['tasks'].some((t: Json) => t['id'] === task!['id'] && t['status'] === 'in_progress'),
        'board does not reflect the move',
      );
      return board['columns'].map((c: Json) => c['key']).join(' → ');
    });
  }

  // ---- marketplace ------------------------------------------------------------------------
  await check('install Code Reviewer (with dependencies)', async () => {
    const plan = await ala.get('/api/marketplace/items/agent/code-reviewer/plan');
    const res = await ala.post('/api/marketplace/installations', { kind: 'agent', slug: 'code-reviewer' }, 201);
    const installed = (await ala.get('/api/marketplace/installations'))['installations'] as Json[];
    const has = (kind: string, slug: string) => installed.some((i) => i['kind'] === kind && i['slug'] === slug);
    for (const [k, s] of [
      ['agent', 'code-reviewer'],
      ['skill', 'review-checklist'],
      ['skill', 'security-review'],
      ['app', 'github'],
    ] as const) {
      assert(has(k, s), `${k}:${s} not installed`);
    }
    // the agent itself is created by the agents module from the marketplace.installed event
    await waitUntil('agent code-reviewer created', async () => ((await ala.get('/api/agents'))['agents'] as Json[]).some((a) => a['slug'] === 'code-reviewer'));
    return `${res['steps'].length} plan steps (${(plan['steps'] ?? plan['plan'] ?? []).length} in the preview)`;
  });

  // ---- workflow with an approval gate -----------------------------------------------------
  await check('Feature delivery: agent step waits on the payer (D9), gate reached and approved', async () => {
    await ala.post('/api/marketplace/installations', { kind: 'workflow', slug: 'feature-delivery' }, 201);
    const def = await waitUntil('feature-delivery definition', async () => {
      const { workflows } = await ala.get('/api/workflows');
      return (workflows as Json[]).find((w) => w['slug'] === 'feature-delivery' || w['sourceRef']?.startsWith('feature-delivery@'));
    });
    const runTask = task ?? (await ala.post('/api/tasks', { projectId: project['id'], title: `Workflow ${RUN}` }, 201))['task'];
    const { run } = await ala.post(`/api/workflows/${def['id']}/runs`, { taskId: runTask['id'], projectId: project['id'] }, 201);
    pages.push(['workflow-run', `/workflows/runs/${run.id}`], ['workflow-editor', `/workflows/${def['id']}`], ['task', `/tasks/${runTask['id']}`]);
    const stepOf = (d: Json, nodeId: string) => (d['run']['steps'] as Json[]).find((s) => s['nodeId'] === nodeId);
    /** PLQ-414 / D9: without a Claude account the agent step does not fail and does not fall back to
     * another account; it waits (`blocked`, `payerBlocked: no_account`) for "Hand off…". D60 with the
     * server runtime off: the payer has no device yet, so the step waits with `payerBlocked: no_runner` */
    const expectBlocked = SERVER_AGENTS ? 'no_account' : 'no_runner';
    const payerBlocked = (step: Json | undefined) => (step?.['status'] === 'blocked' ? ((step['output'] ?? {}) as Json) : null);
    // 1) the first agent step: the payer (Ala) has no Claude account
    const waiting = await waitUntil('requirements step waiting on the payer', async () => {
      const d = await ala.get(`/api/workflows/runs/${run.id}`);
      const step = stepOf(d, 'requirements');
      if (step?.['status'] === 'failed') throw new Error(`step failed instead of waiting on the payer: ${String(step['error']).slice(0, 200)}`);
      return payerBlocked(step) && d['run']['status'] === 'blocked' ? d : null;
    });
    const info = payerBlocked(stepOf(waiting, 'requirements'))!;
    assert(info['payerBlocked'] === expectBlocked, `payerBlocked ${JSON.stringify(info['payerBlocked'])} (expected ${expectBlocked})`);
    assert(info['payerId'] === ala.user['id'], `the payer should be the run's author (is ${info['payerId']})`);
    ok('  agent step waits on the payer', `payerBlocked: ${info['payerBlocked']}, ${String(info['error'] ?? '').slice(0, 70)}`);
    // 2) a human completes the step by hand → the run continues to the first gate
    await ala.post(`/api/workflows/runs/${run.id}/steps/requirements/complete`, {
      output: `# PRD\n\nGoogle sign-in in the desktop app (${RUN}).\n\n- MUST: the hive5://auth redirect works (Given/When/Then)`,
      comment: 'Filled in by hand (smoke test)',
    });
    const gated = await waitUntil('gate_requirements blocked', async () => {
      const d = await ala.get(`/api/workflows/runs/${run.id}`);
      const gate = stepOf(d, 'gate_requirements');
      return gate && gate['status'] === 'blocked' && d['run']['status'] === 'blocked' ? d : null;
    });
    assert(
      (gated['artifacts'] as Json[]).some((a) => a['name'] === 'prd'),
      'manual result was not saved as the prd artifact',
    );
    const pending = (await ala.get('/api/workflows/approvals/pending'))['approvals'] as Json[];
    assert(
      pending.some((a) => a['runId'] === run.id),
      'gate not in my pending approvals',
    );
    // 3) approve → the next agent step (plan) starts and waits on the payer the same way
    await ala.post(`/api/workflows/runs/${run.id}/approvals/gate_requirements`, { decision: 'approve', comment: 'OK' });
    const after = await waitUntil('plan step waiting on the payer', async () => {
      const d = await ala.get(`/api/workflows/runs/${run.id}`);
      const plan = stepOf(d, 'plan');
      if (plan?.['status'] === 'failed') throw new Error(`plan step failed instead of waiting: ${String(plan['error']).slice(0, 200)}`);
      return stepOf(d, 'gate_requirements')?.['status'] === 'succeeded' && payerBlocked(plan)?.['payerBlocked'] === expectBlocked && d['run']['status'] === 'blocked' ? d : null;
    });
    return `run ${after['run']['status']} (plan: payerBlocked ${expectBlocked}), ${after['artifacts']?.length ?? 0} artifact(s)`;
  });

  // ---- knowledge + MCP --------------------------------------------------------------------
  await check('knowledge doc: create, full-text search, MCP', async () => {
    const word = `hummingbird${RUN}`;
    const { doc } = await ala.post(
      '/api/knowledge/docs',
      { scope: { kind: 'org' }, type: 'adr', title: `ADR: desktop sign-in ${RUN}`, body: `Decision: deep link hive5://auth. Keyword ${word}.`, tags: ['auth'] },
      201,
    );
    const search = await bartek.get(`/api/knowledge/search?q=${encodeURIComponent(word)}`);
    const hits = (search['hits'] ?? search['results'] ?? []) as Json[];
    assert(
      hits.some((h) => (h['doc']?.id ?? h['id']) === doc.id),
      `search did not find the doc: ${JSON.stringify(search).slice(0, 200)}`,
    );
    const { token } = await bartek.post('/api/me/tokens', { name: `smoke ${RUN}` });
    const init = await mcp(token, bartek.orgId, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'hive-smoke', version: '1' } });
    assert(init['serverInfo'], 'MCP initialize without serverInfo');
    const tools = await mcp(token, bartek.orgId, 'tools/list', {}, 2);
    assert(
      (tools['tools'] as Json[]).some((t) => t['name'] === 'search_knowledge'),
      'MCP has no search_knowledge',
    );
    const found = await mcp(token, bartek.orgId, 'tools/call', { name: 'search_knowledge', arguments: { query: word } }, 3);
    assert(
      JSON.stringify(found).includes(doc.id) || JSON.stringify(found).includes(word) || JSON.stringify(found).includes('ADR'),
      `MCP search did not return the doc: ${JSON.stringify(found).slice(0, 300)}`,
    );
    // the MCP endpoint never accepts the browser cookie / anonymous calls
    const anon = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert(anon.status === 401, `anonymous /mcp should be 401 (is ${anon.status})`);
    return `${hits.length} hits, MCP ${init['serverInfo']['name']}`;
  });

  // ---- automation -------------------------------------------------------------------------
  await check('create automation + manual run', async () => {
    const { channel } = await ala.post('/api/chat/channels', { name: `auto-${RUN}`, kind: 'public' }, 201);
    const { automation } = await ala.post(
      '/api/automations',
      {
        name: `Greeting ${RUN}`,
        projectId: project['id'],
        enabled: true,
        trigger: { kind: 'schedule', cron: '0 9 * * 1-5', timezone: 'Europe/Warsaw', preset: { type: 'weekdays', time: '09:00' } },
        actions: [{ kind: 'post_message', channelId: channel.id, body: 'Good morning! Automation {{now}}' }],
      },
      201,
    );
    assert(automation['nextRunAt'], 'schedule has no next run');
    await ala.post(`/api/automations/${automation.id}/run`, {}, 202).catch(() => ala.post(`/api/automations/${automation.id}/run`, {}));
    const run = await waitUntil('automation run finished', async () => {
      const { runs } = await ala.get(`/api/automations/${automation.id}/runs`);
      return (runs as Json[]).find((r) => r['status'] !== 'running');
    });
    assert(run['status'] === 'succeeded', `automation run ${run['status']}: ${run['error'] ?? ''}`);
    const { messages } = await ala.get(`/api/chat/channels/${channel.id}/messages`);
    assert(
      (messages as Json[]).some((m) => String(m['body']).startsWith('Good morning!')),
      'automation message not posted',
    );
    return `next run ${automation['nextRunAt']}`;
  });

  // ---- v2 ---------------------------------------------------------------------------------
  await dashboardAndTeamPart(ala, bartek);
  await attachmentsPart(ala, bartek, cezary, project);
  await semanticPart(ala, bartek);
  await a2aPart(ala, bartek);
  await devicePart(ala, bartek, project);
  // ---- v3 (PLAN §15.1) ----------------------------------------------------------------------
  await v3Part(ala, bartek, project);
  // ---- agent governance: consent rules, stop rules, autonomy, plan-first, decisions ----------
  await governancePart(ala, bartek, cezary, project);

  ala.close();
  bartek.close();

  if (SHOTS_DIR) await screenshots(SHOTS_DIR, ala.email, project);

  console.log(`\n${passed} ok, ${skipped} skipped, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}

// ---------------------------------------------------------------------------------------------
// v3: PLAN §15.1
// ---------------------------------------------------------------------------------------------

const mentionOf = (kind: 'user' | 'agent', id: string, name: string) => `@[${name}](${kind}:${id})`;

/** Last agent reply in a channel (finished, not streaming) after `afterId`. */
async function agentReply(client: Client, channelId: string, agentId: string, sinceIso: string, timeoutMs = 20_000): Promise<Json> {
  return waitUntil(
    'agent reply',
    async () => {
      const { messages } = await client.get(`/api/chat/channels/${channelId}/messages?limit=50`);
      return (messages as Json[]).find(
        (m) => m['author']?.kind === 'agent' && m['author']?.id === agentId && m['createdAt'] >= sinceIso && m['metadata']?.streaming !== true && String(m['body'] ?? '').length > 0,
      );
    },
    timeoutMs,
  );
}

async function v3Part(ala: Client, bartek: Client, project: Json): Promise<void> {
  // preview features for both people (Inbox, Channel document)
  for (const c of [ala, bartek]) {
    await c.put('/api/me/features/inbox', { enabled: true });
    await c.put('/api/me/features/channel-canvas', { enabled: true });
  }

  // ---- p.2 reminders ----------------------------------------------------------------------
  await check('v3 reminder: create → fired (due) + notification', async () => {
    const { channel } = await ala.post('/api/chat/channels', { name: `remind-${RUN}`, kind: 'public' }, 201);
    const { message } = await ala.post(`/api/chat/channels/${channel.id}/messages`, { body: `Check the deploy (${RUN})` }, 201);
    const remindAt = new Date(Date.now() + 2500).toISOString();
    const { reminder } = await ala.post('/api/chat/reminders', { target: { kind: 'message', channelId: channel.id, messageId: message.id, threadId: null }, note: 'after the deploy', remindAt }, 201);
    assert(reminder.status === 'pending', `new reminder is ${reminder.status}`);
    const fired = await waitUntil(
      'reminder fired',
      async () => {
        const { reminders } = await ala.get('/api/chat/reminders?status=due');
        return (reminders as Json[]).find((r) => r['id'] === reminder.id);
      },
      45_000,
    );
    const summary = await ala.get('/api/chat/reminders/summary');
    assert(summary['due'] >= 1, 'summary.due should count the fired reminder');
    await ala.waitEvent('notification', (p) => p['notification']?.kind === 'reminder', 10_000);
    // nobody else sees it
    await bartek.get(`/api/chat/reminders/${reminder.id}`, 404);
    pages.push(['reminders', '/chat/reminders']);
    return `${fired['status']}, due=${summary['due']}`;
  });

  // ---- p.5 temporary channel --------------------------------------------------------------
  const dbUrl = env('SMOKE_DATABASE_URL');
  if (!dbUrl) {
    skip('v3 temporary channel archive', 'no SMOKE_DATABASE_URL of the test instance database');
  } else {
    await check('v3 temporary channel: TTL archive (time-shifted), read-only', async () => {
      const { channel } = await ala.post('/api/chat/channels', { name: `tmp-${RUN}`, kind: 'public', ttlDays: 1 }, 201);
      assert(channel.ttlDays === 1 && channel.expiresAt, 'channel has no TTL / expiresAt');
      await ala.post(`/api/chat/channels/${channel.id}/messages`, { body: 'Last message before the silence' }, 201);
      const { default: postgres } = await import('postgres');
      const sql = postgres(dbUrl, { max: 1, onnotice: () => {} });
      try {
        // shift the last activity 2 days back (the instance's clock stays real)
        const res = await sql`UPDATE chat_channels SET last_activity_at = now() - interval '2 days', created_at = now() - interval '2 days' WHERE id = ${channel.id}`;
        assert(res.count === 1, 'time shift did not hit the channel');
      } finally {
        await sql.end();
      }
      const archived = await waitUntil(
        'channel archived by the TTL sweeper',
        async () => {
          const d = await ala.get(`/api/chat/channels/${channel.id}`);
          const c = (d['channel'] ?? d) as Json;
          return c['archivedAt'] ? c : null;
        },
        30_000,
      );
      assert(archived['archiveReason'] === 'ttl', `archive reason ${archived['archiveReason']}`);
      await ala.post(`/api/chat/channels/${channel.id}/messages`, { body: 'should not go through' }, 403);
      return `archive (${archived['archiveReason']})`;
    });
  }

  // ---- p.6 thread follow + also send to channel ----------------------------------------------
  await check('v3 thread: follow, reply also sent to the channel, follower notified', async () => {
    const { channel } = await ala.post('/api/chat/channels', { name: `watki-${RUN}`, kind: 'public' }, 201);
    await bartek.post(`/api/chat/channels/${channel.id}/join`);
    const { message: root } = await ala.post(`/api/chat/channels/${channel.id}/messages`, { body: 'Release plan 3.0' }, 201);
    const sub = await bartek.put(`/api/chat/messages/${root.id}/subscription`, { state: 'following' });
    assert((sub['subscription']?.state ?? sub['state']) === 'following', `subscription: ${JSON.stringify(sub).slice(0, 200)}`);
    const before = bartek.events.length;
    const { message: reply } = await ala.post(`/api/chat/channels/${channel.id}/messages`, { body: 'We freeze the branch on Friday', threadId: root.id, alsoSendToChannel: true }, 201);
    const { messages } = await bartek.get(`/api/chat/channels/${channel.id}/messages?limit=20`);
    assert(
      (messages as Json[]).some((m) => m['id'] === reply.id),
      'reply with "Also send to the channel" is not in the channel',
    );
    await waitUntil('thread notification for the follower', async () => bartek.events.slice(before).find((e) => e.type === 'notification' && e.payload['notification']?.kind === 'thread'));
    return 'followed thread + channel';
  });

  // ---- p.3c / p.3d agent safeguards in chat ----------------------------------------------------
  let agent: Json | undefined;
  let agentChannel: Json | undefined;
  await check('v3 agent invocation policy: a non-owner is refused, the agent stays out of the channel', async () => {
    agent = (await ala.post('/api/agents', { name: `Guard ${RUN}`, permissions: 'read_only', invocationPolicy: { mode: 'owner', allowlist: [] } }, 201))['agent'] as Json;
    assert(agent['invocationPolicy']?.mode === 'owner', 'policy not stored');
    agentChannel = (await ala.post('/api/chat/channels', { name: `agent-${RUN}`, kind: 'public' }, 201))['channel'] as Json;
    await bartek.post(`/api/chat/channels/${agentChannel['id']}/join`);
    const since = new Date().toISOString();
    await bartek.post(`/api/chat/channels/${agentChannel['id']}/messages`, { body: `${mentionOf('agent', agent['id'], agent['name'])} help` }, 201);
    const reply = await agentReply(bartek, agentChannel['id'], agent['id'], since);
    assert(String(reply['body']).includes('You cannot call this agent'), `unexpected reply: ${String(reply['body']).slice(0, 200)}`);
    const { members } = await ala.get(`/api/chat/channels/${agentChannel['id']}/members`);
    assert(!(members as Json[]).some((m) => m['kind'] === 'agent'), 'refused agent was added to the channel');
    pages.push(['agent', `/agents/${agent['id']}`]);
    return 'refused with a readable message';
  });

  if (agent && agentChannel) {
    await check('v3 owner command !stop (owner acknowledged, others refused)', async () => {
      const since = new Date().toISOString();
      await ala.post(`/api/chat/channels/${agentChannel!['id']}/messages`, { body: `${mentionOf('agent', agent!['id'], agent!['name'])} !stop` }, 201);
      const reply = await agentReply(ala, agentChannel!['id'], agent!['id'], since);
      assert(/has no run to stop now|Stopped/.test(String(reply['body'])), `unexpected !stop reply: ${String(reply['body']).slice(0, 200)}`);
      const since2 = new Date().toISOString();
      await bartek.post(`/api/chat/channels/${agentChannel!['id']}/messages`, { body: `${mentionOf('agent', agent!['id'], agent!['name'])} !stop` }, 201);
      const refused = await agentReply(bartek, agentChannel!['id'], agent!['id'], since2);
      assert(refused['id'] !== reply['id'] && /owner|admin|You cannot/i.test(String(refused['body'])), `non-owner !stop: ${String(refused['body']).slice(0, 200)}`);
      const { runs } = await ala.get(`/api/agents/${agent!['id']}/runs?limit=10`);
      const last = (runs as Json[])[0];
      return last ? `run ${last['status']}, cause ${last['provenance']?.kind ?? '?'}` : 'ok';
    });
  }

  // ---- p.3a / p.12 gate rules card --------------------------------------------------------------
  await check('v3 gate rules card: blocked until met, an agent approval does not count as human', async () => {
    const graph = {
      nodes: [
        { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'gate',
          kind: 'approval',
          label: 'Release approval',
          position: { x: 0, y: 100 },
          config: { approvers: [ala.user['id'], bartek.user['id']], mode: 'all', criteria: '- Tests pass\n- Changelog updated' },
        },
        { id: 'end', kind: 'end', label: 'Koniec', position: { x: 0, y: 200 }, config: {} },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'gate' },
        { id: 'e2', source: 'gate', target: 'end' },
      ],
    };
    const { workflow } = await ala.post('/api/workflows', { name: `Gate ${RUN}`, graph }, 201);
    const { run } = await ala.post(`/api/workflows/${workflow.id}/runs`, {}, 201);
    const gateState = async () => {
      const d = await ala.get(`/api/workflows/runs/${run.id}`);
      const approval = (d['approvals'] as Json[]).at(-1)!;
      return { d, approval, req: (id: string) => (approval['card']?.requirements as Json[] | undefined)?.find((r) => r['id'] === id) };
    };
    await waitUntil('gate blocked', async () => (await gateState()).d['run']['status'] === 'blocked');
    pages.push(['gate', `/workflows/runs/${run.id}`]);
    // an agent "approves": recorded as an opinion of its owner, never a human approval
    if (agent) {
      await ala.post(`/api/workflows/runs/${run.id}/approvals/gate/agent`, { agentId: agent['id'], decision: 'approve', comment: 'Agent: looks good' });
      const s = await gateState();
      assert(s.d['run']['status'] === 'blocked', 'agent approval passed the gate');
      assert(
        (s.approval['agentOpinions'] as Json[]).some((o) => o['agentId'] === agent!['id']),
        'agent opinion not recorded',
      );
      assert(s.req('no_agent_substitute')?.['state'] !== 'met' || s.approval['status'] === 'pending', 'agent opinion satisfied a requirement');
    }
    // Ala approves confirming only the first criterion → still blocked (Bartek + criterion 2 missing)
    await ala.post(`/api/workflows/runs/${run.id}/approvals/gate`, { decision: 'approve', checkedCriteria: ['c1'] });
    let s = await gateState();
    assert(s.d['run']['status'] === 'blocked' && s.approval['card']?.satisfied === false, 'gate passed with requirements missing');
    assert(s.req('criteria:c2')?.['state'] === 'pending', `criterion 2: ${JSON.stringify(s.req('criteria:c2'))}`);
    const met = (s.approval['card'].requirements as Json[]).filter((r) => r['state'] === 'met').length;
    // Bartek approves (confirms all) → card green → run finishes
    await bartek.post(`/api/workflows/runs/${run.id}/approvals/gate`, { decision: 'approve' });
    const done = await waitUntil('gate passed', async () => {
      const x = await gateState();
      return x.d['run']['status'] === 'succeeded' ? x : null;
    });
    s = done;
    assert(s.approval['card']?.satisfied === true, 'card not green after all approvals');
    return `${met}/${(s.approval['card'].requirements as Json[]).length} before the second approval, then green`;
  });

  // ---- p.10 / p.11 channel template + canvas -----------------------------------------------------
  let tplChannel: Json | undefined;
  await check('v3 channel from template (Incydent): canvas, TTL, pins', async () => {
    const { templates } = await ala.get('/api/marketplace/channel-templates');
    assert(
      (templates as Json[]).some((t) => t['slug'] === 'incident'),
      'built-in template "incident" missing',
    );
    const res = await ala.post('/api/marketplace/channels/from-template', { slug: 'incident', projectId: project['id'], variables: { name: `Payments ${RUN}`, severity: 'SEV-1' } }, 201);
    tplChannel = res['channel'] as Json;
    assert(res['ttlDays'] === 7, `ttlDays ${res['ttlDays']}`);
    const { canvas } = await ala.get(`/api/canvas/channels/${tplChannel['id']}`);
    assert(canvas.revision >= 1 && String(canvas.body).includes('Timeline'), `canvas: rev ${canvas.revision} ${String(canvas.body).slice(0, 80)}`);
    assert(String(canvas.title).includes(`Payments ${RUN}`), `canvas title ${canvas.title}`);
    const { pins } = await ala.get(`/api/marketplace/channels/${tplChannel['id']}/pins`);
    pages.push(['template-channel', `/chat/${tplChannel['id']}`], ['templates', '/channels/new']);
    return `#${tplChannel['name']} · canvas v${canvas.revision} · ${(pins as Json[]).length} pinned · ${(res['warnings'] as string[]).length} warnings`;
  });

  if (tplChannel) {
    await check('v3 canvas: concurrent edit → 409 canvas_conflict, history', async () => {
      const { canvas } = await ala.get(`/api/canvas/channels/${tplChannel!['id']}`);
      const mine = await ala.put(`/api/canvas/channels/${tplChannel!['id']}`, {
        body: `${canvas.body}
- 10:00 Ala: rollback`,
        expectedRevision: canvas.revision,
      });
      assert(mine['canvas'].revision === canvas.revision + 1, 'save did not bump the revision');
      const conflict = await bartek.put(
        `/api/canvas/channels/${tplChannel!['id']}`,
        {
          body: `${canvas.body}
- 10:01 Bartek: alert`,
          expectedRevision: canvas.revision,
        },
        409,
      );
      assert(JSON.stringify(conflict).includes('canvas_conflict'), `409 without canvas_conflict: ${JSON.stringify(conflict).slice(0, 200)}`);
      const { revisions } = await ala.get(`/api/canvas/channels/${tplChannel!['id']}/revisions`);
      return `${(revisions as Json[]).length} revisions`;
    });
  }

  // ---- p.9 inbox ----------------------------------------------------------------------------------
  await check('v3 inbox: mention and reminder items with stable conversation ids', async () => {
    const { channel } = await bartek.post('/api/chat/channels', { name: `inbox-${RUN}`, kind: 'public' }, 201);
    await ala.post(`/api/chat/channels/${channel.id}/join`);
    const { message } = await bartek.post(`/api/chat/channels/${channel.id}/messages`, { body: `${mentionOf('user', ala.user['id'], ala.name)} can you take a look at the report? (${RUN})` }, 201);
    const inbox = await waitUntil('mention in the inbox', async () => {
      const r = await ala.get('/api/dashboard/inbox?filter=all');
      return (r['items'] as Json[]).some((i) => i['messageId'] === message.id || String(i['preview'] ?? '').includes(RUN)) ? r : null;
    });
    const items = inbox['items'] as Json[];
    const mention = items.find((i) => i['messageId'] === message.id) ?? items.find((i) => String(i['preview'] ?? '').includes(RUN))!;
    assert(typeof mention['conversationId'] === 'string' && mention['conversationId'].length > 0, 'item without conversationId');
    const reminders = await ala.get('/api/dashboard/inbox?filter=reminders');
    assert((reminders['items'] as Json[]).length >= 1, 'no reminder item in the inbox');
    await ala.post('/api/dashboard/inbox/state', { items: [{ id: mention['id'], conversationId: mention['conversationId'] }], done: true });
    const after = await ala.get('/api/dashboard/inbox?filter=all');
    assert(!(after['items'] as Json[]).some((i) => i['id'] === mention['id']), 'item still listed after "Done"');
    pages.push(['inbox', '/dashboard?tab=inbox']);
    return `${items.length} items, ${(reminders['items'] as Json[]).length} reminders, unread: ${JSON.stringify(inbox['counts'])}`;
  });
}

// ---------------------------------------------------------------------------------------------
// agent governance (API level, no Claude account needed): "Permission rules" (D25), "Stop
// rules" (D33), autonomy levels (D32), "Plan first" (D35), decision requests (D30).
// The device part exercises the same decisions on real tool calls.
// ---------------------------------------------------------------------------------------------

async function governancePart(ala: Client, bartek: Client, cezary: Client, project: Json): Promise<void> {
  await check('consent rules (D25): listed, created only from a pending approval of the person', async () => {
    const { rules } = await ala.get('/api/agents/permission-rules');
    assert(Array.isArray(rules), 'rules list missing');
    // there is no route that creates a rule without an approval; an unknown approval is 404
    await ala.post('/api/agents/permission-rules', { key: 'bash_exact:echo x', scope: 'agent' }, 404);
    await ala.get('/api/agents/approvals/00000000-0000-4000-8000-000000000000/rule-options', 404);
    await ala.post('/api/agents/approvals/00000000-0000-4000-8000-000000000000', { decision: 'approve', rule: { key: 'bash_exact:echo x', scope: 'agent' } }, 404);
    pages.push(['permission-rules', '/settings?tab=agents-permission-rules']);
    return `${(rules as Json[]).length} rules`;
  });

  await check('stop rules (D33): built-ins listed, only admins add their own, bad patterns refused', async () => {
    const listing = await bartek.get('/api/agents/stop-rules');
    const builtin = (listing['builtin'] as Json[]).map((r) => r['id']);
    for (const id of ['git_force_push', 'git_reset_hard']) assert(builtin.includes(id), `built-in stop rule ${id} missing`);
    assert(listing['canManage'] === false, 'a member may manage stop rules');
    assert((await ala.get('/api/agents/stop-rules'))['canManage'] === true, 'an admin may not manage stop rules');
    await bartek.post('/api/agents/stop-rules', { label: 'No', pattern: 'docker system prune' }, 403);
    await ala.post('/api/agents/stop-rules', { label: 'Chain', pattern: 'rm -rf; ls' }, 400);
    const label = `Docker cleanup ${RUN}`;
    const { rule } = await ala.post('/api/agents/stop-rules', { label, pattern: `docker system prune ${RUN}`, projectId: project['id'] });
    assert(rule['label'] === label && rule['projectId'] === project['id'], `rule ${JSON.stringify(rule).slice(0, 200)}`);
    await ala.post('/api/agents/stop-rules', { label, pattern: `docker system prune ${RUN}`, projectId: project['id'] }, 409);
    const forProject = await bartek.get(`/api/agents/stop-rules?projectId=${project['id']}`);
    assert(
      (forProject['custom'] as Json[]).some((r) => r['id'] === rule['id']),
      'custom rule not listed for the project',
    );
    await bartek.del(`/api/agents/stop-rules/${rule['id']}`, 403);
    await ala.del(`/api/agents/stop-rules/${rule['id']}`);
    const after = await ala.get('/api/agents/stop-rules');
    assert(!(after['custom'] as Json[]).some((r) => r['id'] === rule['id']), 'removed rule still listed');
    pages.push(['stop-rules', '/settings?tab=agents-stop-rules'], ['auto-decisions', '/agents/decided']);
    return `${builtin.length} built in, a custom one added and removed`;
  });

  await check('autonomy (D32): own level for a project, no org-wide Full, levels for everyone only by admins', async () => {
    const q = `?projectId=${project['id']}`;
    const before = await bartek.get(`/api/agents/autonomy${q}`);
    assert(before['effective']?.level === 'ask', `default level ${JSON.stringify(before['effective'])}`);
    await ala.put('/api/agents/autonomy', { scope: 'org', scopeId: ala.orgId, level: 'full', forEveryone: true }, 400);
    await bartek.put('/api/agents/autonomy', { scope: 'project', scopeId: project['id'], level: 'auto', forEveryone: true }, 403);
    const { view } = await ala.put('/api/agents/autonomy', { scope: 'project', scopeId: project['id'], level: 'auto' });
    assert(view['effective']?.level === 'auto' && view['effective']?.reason === 'set', `Ala's view ${JSON.stringify(view['effective'])}`);
    // Ala's own value covers only her runs
    const other = await bartek.get(`/api/agents/autonomy${q}`);
    assert(other['effective']?.level === 'ask', `Bartek got Ala's level: ${JSON.stringify(other['effective'])}`);
    const { view: reset } = await ala.put('/api/agents/autonomy', { scope: 'project', scopeId: project['id'], level: null });
    assert(reset['effective']?.level === 'ask', `level not removed: ${JSON.stringify(reset['effective'])}`);
    const decisions = await ala.get('/api/agents/autonomy/decisions?today=1&tz=Europe/Warsaw');
    assert(Array.isArray(decisions['entries']) && typeof decisions['today']?.count === 'number', `decisions ${JSON.stringify(decisions).slice(0, 200)}`);
    return `${view['label']}; decided for you today: ${decisions['today'].count}`;
  });

  await check('plan-first (D35): conversation default set by a writer, hidden from outsiders, agent default stored', async () => {
    const { channel } = await ala.post('/api/chat/channels', { name: `plan-${RUN}`, kind: 'private', members: [{ kind: 'user', id: bartek.user['id'] }] }, 201);
    const { setting } = await bartek.put(`/api/agents/plan-first/channels/${channel.id}`, { planFirst: true });
    assert(setting['planFirst'] === true, `setting ${JSON.stringify(setting)}`);
    const read = await ala.get(`/api/agents/plan-first/channels/${channel.id}`);
    assert(read['setting']?.planFirst === true, 'plan-first default not stored');
    await cezary.put(`/api/agents/plan-first/channels/${channel.id}`, { planFirst: false }, 404);
    await cezary.get(`/api/agents/plan-first/channels/${channel.id}`, 404);
    const { plans } = await ala.get(`/api/agents/plans/channel/${channel.id}`);
    assert(Array.isArray(plans) && plans.length === 0, 'unexpected plan cards');
    const { agent } = await ala.post('/api/agents', { name: `Planista ${RUN}`, permissions: 'ask_first', planFirst: true }, 201);
    assert(agent['planFirst'] === true, 'agent plan-first default not stored');
    await bartek.put(`/api/agents/plan-first/channels/${channel.id}`, { planFirst: false });
    return `channel #${channel.name}, agent ${agent['name']}`;
  });

  await check('decisions (D30): scoped token asks, first answer wins, token is no session', async () => {
    const { channel } = await ala.post('/api/chat/channels', { name: `decisions-${RUN}`, kind: 'public' }, 201);
    await bartek.post(`/api/chat/channels/${channel.id}/join`);
    const { token, info } = await ala.post('/api/chat/decision-tokens', { name: `CI ${RUN}`, channelId: channel.id, expiresInDays: 1 }, 201);
    assert(String(token).startsWith('hive_dec_') && info['channelId'] === channel.id, `token info ${JSON.stringify(info)}`);
    const asDecider = (method: string, path: string, body?: unknown, bearer: string = token) =>
      fetch(`${BASE}${path}`, { method, headers: { authorization: `Bearer ${bearer}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    // a decision token never works as a session, a session token never asks
    assert((await asDecider('GET', '/api/me')).status === 401, 'decision token accepted as a session');
    assert((await asDecider('POST', '/api/chat/decisions', { question: 'x?' }, ala.token)).status === 401, 'session token accepted by /api/chat/decisions');
    const created = await asDecider('POST', '/api/chat/decisions', {
      question: `Deploy release ${RUN}?`,
      options: [{ label: 'Deploy', recommended: true }, { label: 'Hold' }],
      context: 'Smoke test',
      timeoutSeconds: 600,
      key: `smoke-${RUN}`,
    });
    const createdText = await created.text();
    assert(created.status === 201, `POST /api/chat/decisions → ${created.status}: ${createdText.slice(0, 300)}`);
    const decision = (JSON.parse(createdText) as Json)['decision'] as Json;
    assert(decision['status'] === 'pending' && decision['channelId'] === channel.id && decision['messageId'], `decision ${JSON.stringify(decision).slice(0, 300)}`);
    await bartek.waitEvent('chat.message.created', (p) => p['message']?.id === decision['messageId']);
    const answered = await bartek.post(`/api/chat/messages/${decision['messageId']}/choice`, { keys: ['B'] }, 201);
    assert(answered['reply'] === null, 'a decision answer must not post a reply / start an agent turn');
    await ala.post(`/api/chat/messages/${decision['messageId']}/choice`, { keys: ['A'] }, 409);
    const got = await asDecider('GET', `/api/chat/decisions/${decision['id']}`);
    const final = ((await got.json()) as Json)['decision'] as Json;
    assert(final['status'] === 'answered' && final['answer']?.key === 'B' && final['answer']?.answeredBy?.id === bartek.user['id'], `final ${JSON.stringify(final).slice(0, 300)}`);
    await ala.del(`/api/chat/decision-tokens/${info['id']}`);
    assert((await asDecider('GET', `/api/chat/decisions/${decision['id']}`)).status === 401, 'revoked token still works');
    return `${final['answer']['label']} (${final['answer']['answeredBy']['name']})`;
  });
}

// ---------------------------------------------------------------------------------------------
// PLAN §14 dashboard + §5a team limits / handoffs
// ---------------------------------------------------------------------------------------------

async function dashboardAndTeamPart(ala: Client, bartek: Client): Promise<void> {
  await check('dashboard: decisions, counters and activity for the signed-in person', async () => {
    const d = await ala.get('/api/dashboard');
    assert(Array.isArray(d['decisions']) && Array.isArray(d['activity']), 'dashboard shape');
    assert(d['counters'] && 'workflows' in d['counters'] && 'tasks' in d['counters'], 'counters missing');
    assert(Array.isArray(d['unavailable']) && d['unavailable'].length === 0, `contributors failed: ${JSON.stringify(d['unavailable'])}`);
    pages.push(['dashboard', '/dashboard'], ['team', '/team']);
    return `${(d['decisions'] as Json[]).length} decisions, ${(d['activity'] as Json[]).length} events`;
  });

  await check('team: shared limits, handoff request reaches the executor dashboard, rejected', async () => {
    await bartek.put('/api/team/settings', { visibility: 'org', acceptsRequests: true });
    const limits = await ala.get('/api/team/limits');
    assert(
      (limits['members'] as Json[]).some((m) => m['userId'] === bartek.user['id'] && m['acceptsRequests'] === true),
      'Bartek not visible / not accepting',
    );
    const { agents } = await ala.get('/api/agents');
    let agent = (agents as Json[])[0];
    agent ??= (await ala.post('/api/agents', { name: `Smoke ${RUN}`, permissions: 'read_only' }, 201))['agent'];
    const { handoff } = await ala.post(
      '/api/team/handoffs',
      { executorId: bartek.user['id'], agentId: agent!['id'], prompt: 'Check something (smoke)', source: { kind: 'manual', title: `Smoke ${RUN}` }, estimate: '1 turn' },
      201,
    );
    assert(handoff['status'] === 'pending', `status ${handoff['status']}`);
    const dash = await bartek.get('/api/dashboard');
    assert(
      (dash['decisions'] as Json[]).some((x) => x['kind'] === 'handoff' && x['ref']?.['handoffId'] === handoff['id']),
      'handoff not on the executor dashboard',
    );
    const { handoff: rejected } = await bartek.post(`/api/team/handoffs/${handoff['id']}/decide`, { decision: 'reject', comment: 'smoke' });
    assert(rejected['status'] === 'rejected', `status ${rejected['status']}`);
    return 'pending → rejected';
  });
}

// ---------------------------------------------------------------------------------------------
// v2: chat attachments
// ---------------------------------------------------------------------------------------------

/** 1×1 PNG */
const PNG_1PX = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/ePQ3bwAAAABJRU5ErkJggg==', 'base64'));

async function attachmentsPart(ala: Client, bartek: Client, cezary: Client, project: Json): Promise<void> {
  await check('attachments: upload, post, permissions, signed link, search', async () => {
    const { channel } = await ala.post('/api/chat/channels', { name: `files-${RUN}`, kind: 'private', projectId: project['id'], members: [{ kind: 'user', id: bartek.user['id'] }] }, 201);
    const word = `attachmentword${RUN}`;
    const { attachment: txt } = await ala.upload('/api/chat/attachments', { name: 'note.txt', type: 'text/plain', data: `Report: ${word}\nEverything works.` }, { channelId: channel.id });
    const { attachment: png } = await ala.upload('/api/chat/attachments', { name: 'zrzut.png', type: 'application/octet-stream', data: PNG_1PX }, { channelId: channel.id });
    assert(txt['mimeType'].startsWith('text/plain'), `text file sniffed as ${txt['mimeType']}`);
    assert(png['mimeType'] === 'image/png', `PNG sniffed as ${png['mimeType']} (declared type must be ignored)`);
    const { message } = await ala.post(`/api/chat/channels/${channel.id}/messages`, { body: 'Report attached', attachmentIds: [txt['id'], png['id']] }, 201);
    assert(message.attachments?.length === 2, 'message should carry 2 attachments');
    await bartek.waitEvent('chat.message.created', (p) => p['message']?.id === message.id);
    const a = (message.attachments as Json[]).find((x) => x['id'] === txt['id'])!;
    const dl = await bartek.raw(a['url']);
    assert(dl.ok && (await dl.text()).includes(word), `member download failed (${dl.status})`);
    assert(dl.headers.get('x-content-type-options') === 'nosniff', 'download without nosniff');
    const denied = await cezary.raw(a['url']);
    assert(denied.status === 404 || denied.status === 403, `outsider could download the file (${denied.status})`);
    const anon = await fetch(`${BASE}${a['url']}`);
    assert(anon.status === 401 || anon.status === 404, `anonymous download should fail (${anon.status})`);
    const { url } = await bartek.post(`/api/chat/attachments/${png['id']}/link`, {});
    const signed = await fetch(url.replace(/^https?:\/\/[^/]+/, BASE));
    assert(signed.ok && signed.headers.get('content-type')?.startsWith('image/png'), `signed link failed (${signed.status})`);
    const hits = await waitUntil('search by attachment content', async () => {
      const { results } = await bartek.get(`/api/chat/search?q=${encodeURIComponent(word)}`);
      return (results as Json[]).find((h) => h['message']?.id === message.id);
    });
    assert((hits['matchedAttachmentIds'] as string[]).includes(txt['id']), 'search hit does not mark the matching file');
    const list = await bartek.get(`/api/chat/attachments?channelId=${channel.id}`);
    assert((list['attachments'] as Json[]).length === 2, 'files list should show both files');
    pages.push(['files', '/files']);
    return `${txt['mimeType']}, ${png['mimeType']} ${png['width'] ?? '?'}×${png['height'] ?? '?'}`;
  });
}

// ---------------------------------------------------------------------------------------------
// v2: semantic knowledge search (the document and the query are Polish on purpose: they check the multilingual model)
// ---------------------------------------------------------------------------------------------

async function semanticPart(ala: Client, bartek: Client): Promise<void> {
  await check('semantic search: found by meaning (or clean full-text fallback)', async () => {
    const { status } = await ala.get('/api/knowledge/semantic');
    const { doc } = await ala.post(
      '/api/knowledge/docs',
      {
        scope: { kind: 'org' },
        type: 'note',
        title: `Polityka urlopowa ${RUN}`,
        body: 'Każdy pracownik ma 26 dni wolnego od pracy w roku. Wniosek o urlop składa się w kadrach z tygodniowym wyprzedzeniem.',
        tags: ['hr'],
      },
      201,
    );
    if (!status['available']) {
      const res = await bartek.get(`/api/knowledge/search?q=${encodeURIComponent('urlop')}&mode=semantic`);
      assert(res['fallback'] || res['mode'] === 'fulltext', 'semantic search without a model must fall back to full-text');
      return `model turned off on the server (${status['unavailableReason']}) → full-text`;
    }
    const waitMs = Number(env('SMOKE_SEMANTIC_WAIT_MS') ?? 120_000);
    const ready = await waitUntil(
      'embedding index up to date',
      async () => {
        const s = (await ala.get('/api/knowledge/semantic'))['status'] as Json;
        if (s['phase'] === 'error') throw new Error(`model: ${s['lastError']}`);
        return s['ready'] && s['pending'] === 0 ? s : null;
      },
      waitMs,
    ).catch((err: unknown) => err as Error);
    if (ready instanceof Error) {
      const res = await bartek.get(`/api/knowledge/search?q=${encodeURIComponent('dni wolne')}&mode=semantic`);
      assert(res['fallback'] || res['mode'] === 'fulltext', 'not ready but no full-text fallback reported');
      return `model not ready (${ready.message}) → full-text`;
    }
    // no shared word with the document: only the vector retriever can find it
    const query = 'ile przysługuje dni odpoczynku zatrudnionym';
    const res = await bartek.get(`/api/knowledge/search?q=${encodeURIComponent(query)}&mode=semantic&minScore=0`);
    const hits = (res['hits'] ?? []) as Json[];
    const hit = hits.find((h) => h['doc']?.id === doc.id);
    assert(hit, `semantic search did not find the doc (mode ${res['mode']}, ${hits.length} hits)`);
    assert((hit['matchedBy'] as string[]).includes('semantic'), 'hit not marked as semantic');
    const hybrid = await bartek.get(`/api/knowledge/search?q=${encodeURIComponent(`Polityka urlopowa ${RUN}`)}`);
    assert(hybrid['mode'] === 'hybrid', `default mode should be hybrid (is ${hybrid['mode']})`);
    return `${ready['model']}: ${ready['indexed']}/${ready['total']}, relevance ${Number(hit['score']).toFixed(2)}`;
  });
}

// ---------------------------------------------------------------------------------------------
// v2: A2A (fake v0.3 peer served by this script + a published Hive5 agent)
// ---------------------------------------------------------------------------------------------

/** Minimal A2A v0.3 agent: card + blocking `message/send` (completes immediately) + `tasks/get`. */
async function startFakePeer(): Promise<{ url: string; texts: string[]; close(): Promise<void> }> {
  const texts: string[] = [];
  const tasks = new Map<string, Json>();
  let origin = '';
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && (req.url === '/.well-known/agent-card.json' || req.url === '/.well-known/agent.json')) {
      return send(200, {
        protocolVersion: '0.3.0',
        name: 'Echo (smoke)',
        description: 'Test A2A agent of the e2e test: answers with an echo',
        url: `${origin}/rpc`,
        preferredTransport: 'JSONRPC',
        version: '1.0.0',
        capabilities: { streaming: false, pushNotifications: false },
        defaultInputModes: ['text/plain'],
        defaultOutputModes: ['text/plain'],
        skills: [{ id: 'echo', name: 'Echo', description: 'Repeats the message', tags: ['test'] }],
      });
    }
    if (req.method !== 'POST' || req.url !== '/rpc') return send(404, { error: 'not found' });
    let raw = '';
    for await (const chunk of req) raw += String(chunk);
    const body = JSON.parse(raw) as { id: number | string; method: string; params: Json };
    const wire = (t: Json) => ({
      kind: 'task',
      id: t['id'],
      contextId: t['contextId'],
      status: {
        state: 'completed',
        timestamp: new Date().toISOString(),
        message: { kind: 'message', role: 'agent', messageId: `${t['id']}-m`, parts: [{ kind: 'text', text: `Echo: ${t['text']}` }] },
      },
      artifacts: [{ artifactId: 'answer', name: 'Answer', parts: [{ kind: 'text', text: `Echo: ${t['text']}` }] }],
    });
    if (body.method === 'message/send') {
      const message = body.params['message'] as { parts: { kind: string; text?: string }[]; contextId?: string };
      const text = message.parts.map((p) => p.text ?? '').join('');
      texts.push(text);
      const t = { id: `t-${texts.length}-${RUN}`, contextId: message.contextId ?? `c-${RUN}`, text };
      tasks.set(t.id, t);
      return send(200, { jsonrpc: '2.0', id: body.id, result: wire(t) });
    }
    if (body.method === 'tasks/get' || body.method === 'tasks/cancel') {
      const t = tasks.get(String(body.params['id']));
      return send(200, t ? { jsonrpc: '2.0', id: body.id, result: wire(t) } : { jsonrpc: '2.0', id: body.id, error: { code: -32001, message: 'Task not found' } });
    }
    return send(200, { jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } });
  };
  const server: Server = createServer((req, res) => void handler(req, res).catch(() => res.end()));
  await new Promise<void>((r) => server.listen(0, env('SMOKE_PEER_HOST') ?? '127.0.0.1', r));
  const addr = server.address();
  origin = `http://${env('SMOKE_PEER_HOST') ?? '127.0.0.1'}:${typeof addr === 'object' && addr ? addr.port : 0}`;
  return { url: origin, texts, close: () => new Promise((r) => server.close(() => r())) };
}

/** The server refused the fake peer's address with its SSRF guard (private / local network). */
const SSRF_BLOCKED_RE = /private or local network|connection is blocked/;

async function a2aPart(ala: Client, bartek: Client): Promise<void> {
  if (env('SMOKE_A2A') === '0') {
    skip('A2A', 'SMOKE_A2A=0');
    return;
  }
  const peer = await startFakePeer();
  try {
    const slug = `echo-${RUN}`.toLowerCase();
    // the fake peer listens on 127.0.0.1 (SMOKE_PEER_HOST): a server without
    // HIVE_A2A_ALLOWED_PRIVATE_HOSTS refuses it, which is the right production behaviour → skip
    const registered = await fetch(`${BASE}/api/a2a/remote-agents`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ala.token}`, 'x-hive-org': ala.orgId, 'content-type': 'application/json' },
      body: JSON.stringify({ cardUrl: `${peer.url}/.well-known/agent-card.json`, slug, auth: { kind: 'none' } }),
    });
    const registeredText = await registered.text();
    const peerHost = new URL(peer.url).hostname;
    let remote: string | undefined;
    if (registered.status === 400 && SSRF_BLOCKED_RE.test(registeredText)) {
      skip(
        'A2A: remote agent (test message, @mention in chat)',
        `the server blocks the private address ${peerHost} of the fake agent (SSRF guard); start the test server with HIVE_A2A_ALLOWED_PRIVATE_HOSTS=${peerHost} or set SMOKE_PEER_HOST to a public address of this machine`,
      );
    } else {
      remote = await check('A2A: register a remote agent (fake v0.3 peer) and send a message', async () => {
        assert(registered.status === 201, `POST /api/a2a/remote-agents → ${registered.status}: ${registeredText.slice(0, 300)}`);
        const { remoteAgent } = JSON.parse(registeredText) as Json;
        assert(remoteAgent['status'] === 'ok', `remote agent status ${remoteAgent['status']}: ${remoteAgent['statusMessage']}`);
        const { task } = await ala.post(`/api/a2a/remote-agents/${remoteAgent.id}/test`, { text: `Ping ${RUN}` });
        assert(task?.['state'] === 'completed' && String(task['output']).includes(`Echo: Ping ${RUN}`), `test message: ${JSON.stringify(task).slice(0, 300)}`);
        const { remoteAgents } = await bartek.get('/api/a2a/mentionables');
        assert(
          (remoteAgents as Json[]).some((r) => r['slug'] === slug),
          'remote agent missing in mentionables',
        );
        return `${remoteAgent['card']?.name} (${remoteAgent['card']?.protocolVersion})`;
      });
    }
    if (remote) {
      await check('A2A: @mention in chat answered in the thread', async () => {
        const { channel } = await bartek.post('/api/chat/channels', { name: `a2a-${RUN}`, kind: 'public' }, 201);
        const { message } = await bartek.post(`/api/chat/channels/${channel.id}/messages`, { body: `@${slug} How are you?` }, 201);
        const reply = await waitUntil('remote agent reply', async () => {
          const { replies } = await bartek.get(`/api/chat/messages/${message.id}/thread`);
          return (replies as Json[]).find((m) => m['metadata']?.a2a?.state === 'completed');
        });
        assert(String(reply['body']).includes('Echo: How are you?'), `unexpected reply: ${String(reply['body']).slice(0, 200)}`);
        return 'reply in the thread';
      });
    }
    await check('A2A: publish a Hive5 agent and fetch its Agent Card', async () => {
      const { agent } = await ala.post('/api/agents', { name: `Public ${RUN}`, role: 'Agent shared over A2A', permissions: 'read_only' }, 201);
      const { agent: view } = await ala.put(`/api/a2a/exposures/${agent.id}`, { enabled: true });
      assert(view['published'], 'exposure not published');
      const { token } = await bartek.post('/api/me/tokens', { name: `a2a ${RUN}` });
      const path = new URL(view['cardUrl']).pathname;
      const res = await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${token}`, 'A2A-Version': '1.0' } });
      assert(res.ok, `card fetch ${res.status}`);
      const card = (await res.json()) as Json;
      assert(card['name'] === agent.name, `card name ${card['name']}`);
      const spa = await fetch(`${BASE}/a2a/does-not/exist/.well-known/agent-card.json`);
      assert(!String(spa.headers.get('content-type')).includes('text/html'), 'unknown /a2a/ path must not fall back to the web app');
      return path;
    });
  } finally {
    await peer.close();
  }
}

// ---------------------------------------------------------------------------------------------
// v2: device runner (real hive5-core binary: pair → runner → agent turn + approval on the device)
// ---------------------------------------------------------------------------------------------

function hive5CoreBin(): string | null {
  const explicit = env('SMOKE_HIVE5_CORE_BIN');
  if (explicit) return existsSync(explicit) ? explicit : null;
  for (const p of ['crates/hive5-core/target/release/hive5-core', 'crates/hive5-core/target/debug/hive5-core']) {
    if (existsSync(join(REPO, p))) return join(REPO, p);
  }
  return null;
}

async function devicePart(ala: Client, bartek: Client, project: Json): Promise<void> {
  const bin = hive5CoreBin();
  if (!bin || env('SMOKE_DEVICE') === '0') {
    skip('device runner', bin ? 'SMOKE_DEVICE=0' : 'no hive5-core binary: cargo build --manifest-path crates/hive5-core/Cargo.toml or SMOKE_HIVE5_CORE_BIN');
    return;
  }
  const claude = env('SMOKE_CLAUDE') ?? join(REPO, 'crates/hive5-core/tests/fake_claude.py');
  const real = !claude.endsWith('fake_claude.py');
  const state = await mkdtemp(join(tmpdir(), 'hive-smoke-device-'));
  const socket = join(state, 'hive5-core.sock');
  // the real CLI needs the user's own login (~/.claude); the fake one gets an empty home
  const childEnv: Record<string, string> = { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: real ? (process.env['HOME'] ?? state) : state, HIVE5_CORE_CLAUDE_PATH: claude, RUST_LOG: 'warn' };
  if (process.env['LANG']) childEnv['LANG'] = process.env['LANG'];
  let runner: ChildProcess | null = null;
  let deviceId = '';
  let repoDir = '';
  try {
    deviceId =
      (await check('device: hive5-core pair (device code approved in Hive5)', async () => {
        const pair = spawn(bin, ['pair', '--server', BASE, '--name', `Smoke ${RUN}`, '--state-dir', state, '--socket', socket], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        pair.stdout.on('data', (d) => (out += String(d)));
        pair.stderr.on('data', (d) => (out += String(d)));
        const exited = new Promise<number>((r) => pair.on('exit', (code) => r(code ?? -1)));
        const code = await waitUntil('pairing code printed', async () => /(?:kod|code):\s*(\S+)/.exec(out)?.[1], 15_000);
        const { pairing } = await ala.get(`/api/runners/pairings/${encodeURIComponent(code)}`);
        assert(pairing['status'] === 'pending', `pairing ${pairing['status']}`);
        // D60: only devices the owner uses as their own take runs without an explicit choice
        const { device } = await ala.post('/api/runners/pairings/approve', { userCode: code, useAsMyDevice: true });
        const exit = await Promise.race([exited, sleep(20_000).then(() => -2)]);
        assert(exit === 0, `hive5-core pair exited with ${exit}: ${out.slice(-300)}`);
        return device['id'] as string;
      })) ?? '';
    if (!deviceId) return;
    // PLQ-578 (D60, i1): a git repository mapped to the smoke project on the device (Device → Projects),
    // with a bare `origin`, for the result review that is accepted and committed on the device
    repoDir = await mkdtemp(join(tmpdir(), 'hive-smoke-repo-'));
    const repo = join(repoDir, 'shop');
    const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Smoke', '-c', 'user.email=smoke@localhost', ...args], { cwd, encoding: 'utf8' }).trim();
    await mkdir(join(repo, 'src'), { recursive: true });
    gitIn(repoDir, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
    gitIn(repo, 'init', '-q', '-b', 'main');
    await writeFile(join(repo, 'src', 'pay.ts'), 'export const fee = 1;\n');
    gitIn(repo, 'add', '.');
    gitIn(repo, 'commit', '-q', '--no-gpg-sign', '-m', 'init');
    gitIn(repo, 'remote', 'add', 'origin', join(repoDir, 'remote.git'));
    const runnerJson = join(state, 'runner.json');
    const cfg = JSON.parse(await readFile(runnerJson, 'utf8')) as Json;
    cfg['projects'] = { ...(cfg['projects'] ?? {}), [project['id']]: repo };
    await writeFile(runnerJson, JSON.stringify(cfg, null, 2), { mode: 0o600 });
    const online = await check('device: hive5-core runner connects (/ws/runner v2)', async () => {
      runner = spawn(bin, ['runner', '--state-dir', state, '--socket', socket, '--foreground'], { env: childEnv, stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      runner.stderr?.on('data', (d) => (err = (err + String(d)).slice(-2000)));
      await waitUntil('device online', async () => ((await ala.get('/api/runners/devices'))['devices'] as Json[]).find((d) => d['id'] === deviceId && d['online']), 20_000).catch((e: unknown) => {
        throw new Error(`${(e as Error).message}; runner: ${err.slice(-400)}`);
      });
      return real ? `Claude Code: ${claude}` : 'fake Claude CLI';
    });
    if (!online) return;
    await check('device: workflow draft written by a judge job on the device (PLQ-571)', async () => {
      // the fake CLI answers the `reply:` line of the prompt (the description is part of it)
      const graph = {
        nodes: [
          { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
          { id: 'gate', kind: 'approval', label: 'Approve', position: { x: 0, y: 0 }, config: { approvers: ['starter'], criteria: 'Looks right' } },
          { id: 'end', kind: 'end', label: 'End', position: { x: 0, y: 0 }, config: {} },
        ],
        edges: [
          { id: 'e1', source: 'start', target: 'gate' },
          { id: 'e2', source: 'gate', target: 'end', condition: 'approve' },
        ],
      };
      const answer = { name: 'Smoke approval', summary: 'One approval by the starter.', assumptions: [], unknowns: [], trigger: { kind: 'manual', detail: 'by hand' }, graph };
      const description = real ? 'When I start it, I approve the result and the workflow ends.' : `When I start it, I approve the result and the workflow ends.\nreply:${JSON.stringify(answer)}`;
      const draft = await ala.post('/api/workflows/draft', { description });
      const kinds = (((draft['definition'] as Json)['graph'] as Json)['nodes'] as Json[]).map((n) => n['kind']);
      assert(kinds.includes('approval'), `draft nodes: ${kinds.join(',')}`);
      return `${kinds.length} nodes, ${draft['attempts']} attempt(s)`;
    });
    const { agent } = await ala.post('/api/agents', { name: `Device ${RUN}`, role: 'e2e test agent on the device', permissions: 'ask_first', runnerTarget: `device:${deviceId}` }, 201);
    const runOf = async (runId: string) => ala.get(`/api/agents/runs/${runId}`);
    await check('device: agent turn on the device', async () => {
      const prompt = real ? 'Reply with exactly one word: OK' : 'hi from the e2e test';
      const { run } = await ala.post(`/api/agents/${agent.id}/runs`, { prompt }, 201);
      const done = await waitUntil(
        'device run finished',
        async () => {
          const d = await runOf(run.id);
          return d['run']['finishedAt'] ? d : null;
        },
        180_000,
      );
      assert(done['run']['status'] === 'succeeded', `run ${done['run']['status']}: ${done['run']['error']}`);
      assert(done['run']['runtime'] === 'device' && String(done['run']['runner']).startsWith('device:'), `run executed on ${done['run']['runner']} (${done['run']['runtime']})`);
      const result = String(done['run']['result'] ?? '');
      assert(real ? /\bOK\b/i.test(result) : result.includes(prompt), `unexpected result: ${result.slice(0, 200)}`);
      const types = (done['events'] as Json[]).map((e) => e['type']);
      assert(types.includes('message') && types.at(-1) === 'done', `transcript: ${types.join(',')}`);
      pages.push(['device-run', `/agents/runs/${run.id}`]);
      return `"${result.trim().slice(0, 40)}", ${types.length} events`;
    });
    await check('device: ask-first tool approval round trip', async () => {
      const prompt = real ? 'Use the Write tool to create the file hive-smoke.txt with the content OK. Then reply with one word: Saved' : 'tool:Bash:echo smoke';
      const { run } = await ala.post(`/api/agents/${agent.id}/runs`, { prompt }, 201);
      const blocked = await waitUntil(
        'approval requested',
        async () => {
          const d = await runOf(run.id);
          if (d['run']['finishedAt']) throw new Error(`run finished without asking: ${d['run']['status']} ${d['run']['error'] ?? ''}`);
          return (d['approvals'] as Json[]).find((a) => a['status'] === 'pending') ? d : null;
        },
        180_000,
      );
      assert(blocked['run']['status'] === 'blocked', `run should be blocked (is ${blocked['run']['status']})`);
      const approval = (blocked['approvals'] as Json[]).find((a) => a['status'] === 'pending')!;
      await ala.post(`/api/agents/approvals/${approval['id']}`, { decision: 'approve' });
      const done = await waitUntil(
        'approved run finished',
        async () => {
          const d = await runOf(run.id);
          return d['run']['finishedAt'] ? d : null;
        },
        180_000,
      );
      assert(done['run']['status'] === 'succeeded', `run ${done['run']['status']}: ${done['run']['error']}`);
      // run details list open approvals only: the decided one is gone, the transcript has the tool call
      assert(!(done['approvals'] as Json[]).some((a) => a['id'] === approval['id'] && a['status'] === 'pending'), 'approval still pending');
      const types = (done['events'] as Json[]).map((e) => e['type']);
      assert(types.includes('approval_request') || types.includes('tool_use'), `no approval/tool in the transcript: ${types.join(',')}`);
      return `${approval['title'] ?? approval['tool'] ?? 'tool'} → approved`;
    });
    if (real) {
      skip('device: consent rule, autonomy Auto, stop rule over Full, plan-first', 'they need the fake CLI (SMOKE_CLAUDE points to the real Claude Code)');
      skip('device: "Decide and report" (D57)', 'it needs the fake CLI (SMOKE_CLAUDE points to the real Claude Code)');
    } else {
      await deviceGovernance(ala, agent as Json, runOf);
      await deviceDecideAndReport(ala, agent as Json, runOf);
    }
    if (SERVER_AGENTS) {
      skip('D60: agents only on devices', 'the server runtime is on (HIVE_LEGACY_SERVER_RUNTIME=1); start the server without it');
    } else {
      const stopRunner = async () => {
        const r = runner as ChildProcess | null;
        if (r && r.exitCode === null && r.signalCode === null) {
          r.kill('SIGTERM');
          await Promise.race([new Promise((res) => r.on('exit', res)), sleep(10_000)]);
        }
      };
      await d60Part({ ala, bartek, project, agent: agent as Json, deviceId, repo, real, runOf, stopRunner });
    }
  } finally {
    const r = runner as ChildProcess | null;
    if (r && r.exitCode === null && r.signalCode === null) {
      r.kill('SIGTERM');
      await Promise.race([new Promise((res) => r.on('exit', res)), sleep(10_000)]);
    }
    if (deviceId) await ala.del(`/api/runners/devices/${deviceId}`).catch(() => {});
    await rm(state, { recursive: true, force: true }).catch(() => {});
    if (repoDir) await rm(repoDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * PLQ-578 (D60): with the server runtime off (HIVE_LEGACY_SERVER_RUNTIME unset) every agent session
 * and every model call runs on the payer's own device. Real `hive5-core` paired as Ala's device
 * (fake or real Claude CLI): the device reports its provider login, a chat run lands on it, a
 * webhook-started workflow runs on the author's device with the network restriction forced (b1), a
 * code result is reviewed and accepted on the device (i1), a person without a device is blocked at
 * once and an offline device makes a run wait with a deadline, then blocks it with "Hand off..." (a1).
 * (The judge job on the device is the "workflow draft" check above.)
 */
async function d60Part(c: {
  ala: Client;
  bartek: Client;
  project: Json;
  agent: Json;
  deviceId: string;
  repo: string;
  real: boolean;
  runOf: (runId: string) => Promise<Json>;
  stopRunner: () => Promise<void>;
}): Promise<void> {
  const { ala, bartek, project, agent, deviceId, repo, real, runOf } = c;
  const finished = (runId: string, timeoutMs = 180_000) =>
    waitUntil(
      'run finished',
      async () => {
        const d = await runOf(runId);
        return d['run']['finishedAt'] ? d : null;
      },
      timeoutMs,
    );
  const onDevice = (run: Json) => run['runtime'] === 'device' && run['runner'] === `device:${deviceId}`;
  const gitIn = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  let waitingRunId = '';

  await check('D60: the device reports its provider login (device.providers), the server keeps none', async () => {
    const status = await waitUntil(
      'device login reported',
      async () => {
        const s = (await ala.get('/api/agents/providers/claude/status'))['status'] as Json;
        const d = ((s['devices'] ?? []) as Json[]).find((x) => x['deviceId'] === deviceId);
        return d && d['loggedIn'] !== null && d['loggedIn'] !== undefined ? s : null;
      },
      30_000,
    );
    assert(status['source'] === 'devices', `status source ${status['source']}`);
    assert(status['serverLogin']?.['allowed'] === false, `the server login is offered: ${JSON.stringify(status['serverLogin'])}`);
    const d = ((status['devices'] as Json[]) ?? []).find((x) => x['deviceId'] === deviceId)!;
    if (!real) assert(d['loggedIn'] === true && status['connected'] === true, `fake CLI login not reported: loggedIn ${d['loggedIn']}`);
    // never print the account (email) of a real login
    return `loggedIn ${d['loggedIn']}, connected ${status['connected']}`;
  });

  if (real) skip('D60: chat run on the device', 'covered by "agent turn on the device"; saves a real turn');
  else
    await check("D60: an @mention in a channel runs on the payer's device", async () => {
      const { channel } = await ala.post('/api/chat/channels', { name: `d60-${RUN}`, kind: 'public' }, 201);
      const since = new Date().toISOString();
      await ala.post(`/api/chat/channels/${channel.id}/messages`, { body: `${mentionOf('agent', agent['id'], agent['name'])} hello from the D60 smoke` }, 201);
      const reply = await agentReply(ala, channel.id, agent['id'], since, 60_000);
      const runId = String(reply['metadata']?.['runId'] ?? '');
      assert(runId, 'the reply has no run');
      const run = (await finished(runId))['run'] as Json;
      assert(run['status'] === 'succeeded' && onDevice(run), `run ${run['status']} on ${run['runner']} (${run['runtime']}): ${run['error'] ?? ''}`);
      return `reply "${String(reply['body']).slice(0, 40)}", ${run['runner']}`;
    });

  await check("D60: a webhook start runs the workflow on the author's device with the network restriction forced (b1)", async () => {
    const secret = `whsec-${RUN}`;
    await ala.put('/api/automations/integrations/github', { enabled: true, settings: { token: `ghp_smoke_${RUN}`, webhookSecret: secret } });
    const node = (id: string, kind: string, config: Json = {}, label = id) => ({ id, kind, label, position: { x: 0, y: 0 }, config });
    const prompt = real ? 'Reply with exactly one word: OK' : `webhook step ${RUN}`;
    const graph = {
      nodes: [node('start', 'start'), node('work', 'agent', { agentId: agent['id'], instruction: prompt }, 'Work'), node('end', 'end')],
      edges: [
        { id: 'e1', source: 'start', target: 'work' },
        { id: 'e2', source: 'work', target: 'end' },
      ],
    };
    const { workflow } = await ala.post('/api/workflows', { name: `Webhook ${RUN}`, graph }, 201);
    const { automation } = await ala.post(
      '/api/automations',
      { name: `PR → workflow ${RUN}`, enabled: true, trigger: { kind: 'webhook', source: 'github', event: 'pull_request.*' }, actions: [{ kind: 'run_workflow', workflowId: workflow.id }] },
      201,
    );
    const body = JSON.stringify({
      action: 'opened',
      repository: { full_name: `smoke/repo-${RUN}` },
      pull_request: {
        number: 7,
        title: 'D60 smoke',
        body: null,
        html_url: 'https://example.invalid/pr/7',
        state: 'open',
        user: { login: 'smoke' },
        head: { ref: 'feat', sha: 'a'.repeat(40) },
        base: { ref: 'main' },
      },
      sender: { login: 'smoke' },
    });
    // unsigned: refused before anything starts
    const unsigned = await fetch(`${BASE}/api/plugins/github/webhook?org=${ala.orgId}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request' }, body });
    assert(unsigned.status === 401, `unsigned webhook HTTP ${unsigned.status}`);
    const res = await fetch(`${BASE}/api/plugins/github/webhook?org=${ala.orgId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` },
      body,
    });
    assert(res.status === 202, `webhook HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const wfRun = await waitUntil(
      'webhook workflow run settled',
      async () => {
        const runs = (await ala.get(`/api/workflows/runs?workflowId=${workflow.id}`))['runs'] as Json[];
        const r = runs[0];
        return r && ['succeeded', 'failed', 'cancelled', 'blocked'].includes(r['status']) ? r : null;
      },
      180_000,
    );
    const detail = await ala.get(`/api/workflows/runs/${wfRun['id']}`);
    const step = (detail['run']['steps'] as Json[]).find((x) => x['nodeId'] === 'work');
    assert(detail['run']['status'] === 'succeeded', `workflow run ${detail['run']['status']}: ${detail['run']['error'] ?? ''} ${JSON.stringify(step?.['output'] ?? {}).slice(0, 300)}`);
    assert(detail['run']['provenance']?.['kind'] === 'webhook' && detail['run']['provenance']?.['onBehalfOfOwner'] === false, `provenance ${JSON.stringify(detail['run']['provenance'])}`);
    const agentRunId = String(step?.['meta']?.['agentRunId'] ?? step?.['output']?.['agentRunId'] ?? '');
    assert(agentRunId, `the step has no agent run: ${JSON.stringify(step).slice(0, 300)}`);
    const run = (await runOf(agentRunId))['run'] as Json;
    assert(onDevice(run), `the step ran on ${run['runner']} (${run['runtime']})`);
    assert(run['actingUserId'] === ala.user['id'], `the step was paid by ${run['actingUserId']} (the author pays, D9)`);
    assert(run['network']?.['restricted'] === true && run['network']?.['forced'] === true, `network ${JSON.stringify(run['network'])}`);
    const autoRuns = (await ala.get(`/api/automations/${automation.id}/runs`))['runs'] as Json[];
    assert(autoRuns[0]?.['status'] === 'succeeded', `automation run ${autoRuns[0]?.['status']}: ${autoRuns[0]?.['error'] ?? ''}`);
    await ala.patch(`/api/automations/${automation.id}`, { enabled: false }).catch(() => {});
    return `${run['runner']}, network ${run['network']['access']} (forced), sandbox ${run['sandbox'] ?? '?'}`;
  });

  if (real) skip('D60: code result review accepted on the device', 'it needs the fake CLI (it edits the repository by a `write:` line)');
  else
    await check('D60: a code result is reviewed and accepted on the device, then committed and pushed there (i1)', async () => {
      const head = gitIn('rev-parse', 'HEAD');
      const { run } = await ala.post(`/api/agents/${agent['id']}/runs`, { prompt: `write:src/pay.ts ${JSON.stringify('export const fee = 2;\n')}`, projectId: project['id'] }, 201);
      const d = await finished(run.id);
      assert(d['run']['status'] === 'succeeded' && onDevice(d['run']), `run ${d['run']['status']} on ${d['run']['runner']}: ${d['run']['error'] ?? ''}`);
      const review = await waitUntil('result review of the device run', async () => (await ala.get(`/api/agents/runs/${run.id}/review`))['review'] as Json | null, 30_000);
      assert(review['latestVersion'] === 1, `latest version ${review['latestVersion']}`);
      const files = ((review['versions'] as Json[])[0]!['files'] as Json[]).map((f) => `${f['path']}:${f['change']}`);
      assert(files.join(',') === 'src/pay.ts:modified', `files ${files.join(',')}`);
      const { diff } = await ala.get(`/api/agents/reviews/${review['id']}/diff?version=1`);
      const lines = ((diff['files'] as Json[])[0]!['hunks'] as Json[]).flatMap((h) => h['lines'] as Json[]);
      assert(
        lines.some((l) => l['kind'] === 'add' && l['text'] === 'export const fee = 2;'),
        `diff ${JSON.stringify(lines).slice(0, 300)}`,
      );
      assert(gitIn('rev-parse', 'HEAD') === head, 'the branch moved before acceptance');
      await ala.post(`/api/agents/reviews/${review['id']}/accept`, { version: 1 });
      const merged = (await ala.post(`/api/agents/reviews/${review['id']}/merge`, { version: 1 }))['review'] as Json;
      assert(merged['status'] === 'merged' && merged['merge']?.['pushed'] === true, `merge ${JSON.stringify(merged['merge'] ?? merged['status'])}`);
      const sha = gitIn('rev-parse', 'HEAD');
      assert(sha === merged['merge']['commitSha'] && sha !== head, `HEAD ${sha} vs commit ${merged['merge']['commitSha']}`);
      assert(execFileSync('git', ['--git-dir', join(repo, '..', 'remote.git'), 'rev-parse', 'main'], { encoding: 'utf8' }).trim() === sha, 'origin/main was not pushed');
      return `v1 accepted, commit ${sha.slice(0, 8)} on ${merged['merge']['branch']}, pushed`;
    });

  await check('D60: a person without a device is blocked at once with "Hand off..."', async () => {
    const { run } = await bartek.post(`/api/agents/${agent['id']}/runs`, { prompt: 'no device here' }, 201);
    const d = await waitUntil(
      'blocked run',
      async () => {
        const x = await bartek.get(`/api/agents/runs/${run.id}`);
        return x['run']['finishedAt'] ? x : null;
      },
      15_000,
    );
    assert(d['run']['status'] === 'failed' && /no device to run it on/.test(String(d['run']['error'])), `run ${d['run']['status']}: ${d['run']['error']}`);
    assert(!String(d['run']['runner'] ?? '').startsWith('device:'), `ran on ${d['run']['runner']}`);
    return `failed (no_runner): ${String(d['run']['error']).slice(0, 60)}`;
  });

  await c.stopRunner();
  await check('D60: an offline device: the run waits with a deadline, "Move to the server" is refused', async () => {
    await waitUntil('device offline', async () => !((await ala.get('/api/runners/devices'))['devices'] as Json[]).find((d) => d['id'] === deviceId)?.['online'], 20_000);
    const { run } = await ala.post(`/api/agents/${agent['id']}/runs`, { prompt: 'waiting for my device' }, 201);
    const waiting = await waitUntil('waiting_for_runner', async () => {
      const x = (await runOf(run.id))['run'] as Json;
      if (x['finishedAt']) throw new Error(`run finished: ${x['status']} ${x['error'] ?? ''}`);
      return x['status'] === 'waiting_for_runner' ? x : null;
    });
    assert(waiting['runnerWaitUntil'], 'no deadline');
    const minutes = Math.round((Date.parse(waiting['runnerWaitUntil']) - Date.now()) / 60_000);
    assert(minutes > 25 && minutes <= 30, `deadline in ${minutes} min (expected 30, chat queue)`);
    const move = await ala.req('POST', `/api/agents/runs/${run.id}/move-to-server`, {}, 409);
    assert(move['error']?.['code'] === 'server_disabled', `move-to-server ${JSON.stringify(move)}`);
    waitingRunId = run.id;
    return `waits until ${waiting['runnerWaitUntil']} (${minutes} min)`;
  });
  const dbUrl = env('SMOKE_DATABASE_URL');
  if (!waitingRunId) return;
  if (!dbUrl) {
    skip('D60: the deadline passes: blocked with "Hand off..."', 'no SMOKE_DATABASE_URL to move the deadline');
    await ala.post(`/api/agents/runs/${waitingRunId}/cancel`, {}).catch(() => {});
    return;
  }
  await check('D60: the deadline passes: the run is blocked (no_runner) with "Hand off..."', async () => {
    const { default: postgres } = await import('postgres');
    const sql = postgres(dbUrl, { max: 1, onnotice: () => {} });
    try {
      const res = await sql`UPDATE agent_runs SET runner_wait_until = now() - interval '1 second' WHERE id = ${waitingRunId} AND status = 'waiting_for_runner'`;
      assert(res.count === 1, 'the deadline shift did not hit the run');
    } finally {
      await sql.end();
    }
    const d = await finished(waitingRunId, 30_000);
    assert(d['run']['status'] === 'failed' && /came online within 30 minutes/.test(String(d['run']['error'])), `run ${d['run']['status']}: ${d['run']['error']}`);
    return String(d['run']['error']).slice(0, 80);
  });
}

/**
 * The permission decisions on real tool calls of the device (fake CLI: `tool:Bash:<command>` asks
 * the permission tool, the protocol v2 runner asks the server). Order of the single decision path
 * (D25 / D32 / D33 / D35): stops → planning → "Always allow" rules → autonomy level.
 */
async function deviceGovernance(ala: Client, agent: Json, runOf: (runId: string) => Promise<Json>): Promise<void> {
  // no projectId: the device has no local folder for the smoke project (Device → Projects)
  const start = async (prompt: string, extra: Json = {}) => (await ala.post(`/api/agents/${agent['id']}/runs`, { prompt, ...extra }, 201))['run'] as Json;
  const finished = (runId: string) =>
    waitUntil(
      'device run finished',
      async () => {
        const d = await runOf(runId);
        return d['run']['finishedAt'] ? d : null;
      },
      180_000,
    );
  const pendingApproval = (runId: string) =>
    waitUntil(
      'approval requested',
      async () => {
        const d = await runOf(runId);
        if (d['run']['finishedAt']) throw new Error(`run finished without asking: ${d['run']['status']} ${d['run']['result'] ?? d['run']['error'] ?? ''}`);
        return (d['approvals'] as Json[]).find((a) => a['status'] === 'pending');
      },
      180_000,
    );
  /** run events carry their fields under `data` */
  const eventsOf = (d: Json, type: string) => (d['events'] as Json[]).filter((e) => e['type'] === type).map((e) => (e['data'] ?? e) as Json);
  const autoEvents = (d: Json) => eventsOf(d, 'approval_auto');

  await check('device: consent rule from an approval (D25), the same call then passes without asking', async () => {
    const prompt = `tool:Bash:echo rule-${RUN}`;
    const first = await start(prompt);
    const approval = await pendingApproval(first['id']);
    const options = (await ala.get(`/api/agents/approvals/${approval['id']}/rule-options`))['options'] as Json;
    assert(options['eligible'] === true && (options['proposals'] as Json[]).length > 0, `rule options ${JSON.stringify(options).slice(0, 300)}`);
    const proposal = (options['proposals'] as Json[])[0]!;
    const decided = await ala.post(`/api/agents/approvals/${approval['id']}`, { decision: 'approve', rule: { key: proposal['key'], scope: 'agent' } });
    const rule = decided['rule'] as Json;
    assert(rule?.['id'], 'approval did not create a rule');
    const d1 = await finished(first['id']);
    assert(d1['run']['status'] === 'succeeded', `first run ${d1['run']['status']}: ${d1['run']['error'] ?? ''}`);
    const second = await start(prompt);
    const d2 = await finished(second['id']);
    assert(d2['run']['status'] === 'succeeded' && String(d2['run']['result']).includes('allowed'), `second run ${d2['run']['status']}: ${d2['run']['result'] ?? d2['run']['error'] ?? ''}`);
    assert(!(d2['approvals'] as Json[]).some((a) => a['status'] === 'pending'), 'second run asked again');
    const auto = autoEvents(d2);
    assert(
      auto.some((e) => e['ruleId'] === rule['id']),
      `no approval_auto by the rule: ${JSON.stringify(auto).slice(0, 300)}`,
    );
    const { rules } = await ala.get(`/api/agents/permission-rules?agentId=${agent['id']}`);
    const listed = (rules as Json[]).find((r) => r['id'] === rule['id']);
    assert(listed && Number(listed['useCount']) >= 1, `rule not listed / not used: ${JSON.stringify(listed).slice(0, 200)}`);
    await ala.del(`/api/agents/permission-rules/${rule['id']}`);
    return `"${proposal['label']}" used ${listed['useCount']}×, then revoked`;
  });

  await check('device: autonomy Auto (D32) allows a low-risk call and records it', async () => {
    const run = await start(`tool:Bash:ls`, { autonomyLevel: 'auto' });
    const d = await finished(run['id']);
    assert(d['run']['status'] === 'succeeded' && String(d['run']['result']).includes('allowed'), `run ${d['run']['status']}: ${d['run']['result'] ?? d['run']['error'] ?? ''}`);
    const auto = autoEvents(d);
    assert(
      auto.some((e) => e['via'] === 'autonomy' && e['level'] === 'auto'),
      `no approval_auto by the level: ${JSON.stringify(d['events']).slice(0, 300)}`,
    );
    const { entries } = await ala.get('/api/agents/autonomy/decisions?limit=50');
    assert(
      (entries as Json[]).some((e) => e['runId'] === run['id'] && e['via'] === 'autonomy'),
      'call missing in "What Hive5 decided for you"',
    );
    return String(auto[0]?.['rule'] ?? 'level Auto');
  });

  await check('device: a stop rule (D33) waits for a person even with autonomy Full', async () => {
    const run = await start('tool:Bash:git push --force origin main', { autonomyLevel: 'full' });
    const approval = await pendingApproval(run['id']);
    assert(approval['stopRule']?.id === 'git_force_push', `approval without the stop rule: ${JSON.stringify(approval['stopRule'])}`);
    const options = (await ala.get(`/api/agents/approvals/${approval['id']}/rule-options`))['options'] as Json;
    assert(options['eligible'] === false, 'a stop rule call offered an "Always allow" rule');
    await ala.post(`/api/agents/approvals/${approval['id']}`, { decision: 'reject', comment: 'Bez force push (smoke)', lesson: false });
    const d = await finished(run['id']);
    assert(String(d['run']['result'] ?? '').includes('denied'), `the call was not denied: ${d['run']['result'] ?? d['run']['error'] ?? ''}`);
    return `${approval['stopRule'].label} → denied`;
  });

  await check('device: plan-first run (D35) is read-only, a tool call is refused without asking', async () => {
    const run = await start('tool:Bash:echo plan', { planFirst: true });
    const d = await waitUntil(
      'planning turn ended',
      async () => {
        const x = await runOf(run['id']);
        if ((x['approvals'] as Json[]).some((a) => a['status'] === 'pending')) throw new Error('a planning run asked for an approval');
        return x['run']['finishedAt'] || x['run']['status'] === 'blocked' ? x : null;
      },
      180_000,
    );
    const result = String(d['run']['result'] ?? '');
    assert(result.includes('denied') && !result.includes('allowed'), `tool call not refused: ${result.slice(0, 200)} (${d['run']['status']})`);
    assert(!autoEvents(d).length, 'a planning run auto-allowed a call');
    if (!d['run']['finishedAt']) await ala.post(`/api/agents/runs/${run['id']}/cancel`, {}).catch(() => {});
    const refusal = eventsOf(d, 'thinking').find((e) => String(e['text'] ?? '').startsWith('"Plan first"'));
    return `run ${d['run']['status']}, ${refusal ? 'refused by the server' : 'refused by the runner (read-only)'}`;
  });
}

/**
 * PLQ-561 (D57) "Decide and report" on a device run. The fake CLI calls Hive5 tools through the
 * run-scoped MCP (`hive:<tool>:<json>` lines, `wait:<sec>` keeps the turn open): the agent's own
 * questions are decided with its recommended option, recorded and reported (Inbox), "OK, keep it"
 * and "Change to" (first click wins, the clicker pays), the flow budget parks the run and
 * "Continue" resumes it, and a personal API token cannot switch the mode on.
 */
async function deviceDecideAndReport(ala: Client, agent: Json, runOf: (runId: string) => Promise<Json>): Promise<void> {
  const budget = { maxUnreviewedDecisions: 20, maxRuns: 50, maxWindowSharePercent: 60, maxDurationHours: 24 };
  const longFlow = (b: Json = budget) => ({ mode: 'decide_and_report', budget: b, toolApprovalPolicy: 'wait', planFirstAtStart: false });
  const hive = (tool: string, args: Json) => `hive:${tool}:${JSON.stringify(args)}`;
  const finished = (runId: string, timeoutMs = 180_000) =>
    waitUntil(
      'device run finished',
      async () => {
        const d = await runOf(runId);
        return d['run']['finishedAt'] ? d : null;
      },
      timeoutMs,
    );
  const decisionsOf = async (runId: string) => ala.get(`/api/agents/runs/${runId}/decisions`);
  await ala.put('/api/me/features/inbox', { enabled: true }).catch(() => {});

  let runId = '';
  const decided = await check('decide and report: the agent decides its own questions, the run does not wait', async () => {
    const prompt = [
      hive('request_decision', {
        question: `Which cache for the smoke (${RUN})?`,
        options: [{ label: 'Redis' }, { label: 'In memory', recommended: true }],
        reason: 'Enough for one process; no new service to run.',
      }),
      hive('ask_choices', {
        question: 'Which log format?',
        options: [{ label: 'JSON', recommended: true }, { label: 'Plain text' }],
        reason: 'Machine readable, the rest of Hive5 logs JSON.',
      }),
    ].join('\n');
    const { run } = await ala.post(`/api/agents/${agent['id']}/runs`, { prompt, longFlow: longFlow() }, 201);
    runId = run.id;
    const d = await finished(run.id);
    assert(d['run']['status'] === 'succeeded', `run ${d['run']['status']}: ${d['run']['error'] ?? ''}`);
    const result = String(d['run']['result'] ?? '');
    assert((result.match(/"status":\s*"decided"/g) ?? []).length === 2, `the tools did not decide: ${result.slice(0, 400)}`);
    assert(!(d['approvals'] as Json[]).length, 'the run asked for an approval');
    const statuses = (d['events'] as Json[]).filter((e) => e['type'] === 'status').map((e) => (e['data'] ?? e)['status']);
    assert(!statuses.includes('blocked'), `the run waited: ${statuses.join(',')}`);
    const info = await decisionsOf(run.id);
    assert(info['decisionMode'] === 'decide_and_report', `mode ${info['decisionMode']}`);
    const list = info['decisions'] as Json[];
    assert(list.length === 2, `${list.length} decisions recorded`);
    const bySource = Object.fromEntries(list.map((x) => [x['source'], x])) as Record<string, Json>;
    assert(bySource['request_decision']?.['chosenKey'] === 'B' && bySource['ask_choices']?.['chosenKey'] === 'A', `chosen ${list.map((x) => `${x['source']}=${x['chosenKey']}`).join(', ')}`);
    assert(
      list.every((x) => x['status'] === 'decided' && String(x['reason']).length > 0),
      'a decision without a reason or not "decided"',
    );
    pages.push(['decide-and-report-run', `/agents/runs/${run.id}`]);
    return `${list.map((x) => `${x['source']} → ${x['chosenKey']}`).join(', ')}, mode ${info['decisionMode']}`;
  });
  if (!decided) return;
  const decisions = (await decisionsOf(runId))['decisions'] as Json[];
  const keep = decisions.find((x) => x['source'] === 'ask_choices')!;
  const change = decisions.find((x) => x['source'] === 'request_decision')!;

  await check('decide and report: one Inbox item per flow under "Agent decisions", not under "Needs a decision"', async () => {
    const conversationId = `flow:${runId}`;
    const items = await waitUntil('agent decisions in the Inbox', async () => {
      const r = (await ala.get('/api/dashboard/inbox?filter=agent_decisions'))['items'] as Json[];
      const mine = r.filter((i) => i['conversationId'] === conversationId);
      return mine.length ? mine : null;
    });
    assert(items.length === 1 && items[0]!['kind'] === 'agent_decision', `${items.length} items: ${items.map((i) => i['kind']).join(',')}`);
    assert(items[0]!['needsAction'] === false, 'the item needs action');
    const needs = (await ala.get('/api/dashboard/inbox?filter=needs_action'))['items'] as Json[];
    assert(!needs.some((i) => i['conversationId'] === conversationId), 'the flow is listed under "Needs a decision"');
    return String(items[0]!['title']);
  });

  await check('decide and report: "OK, keep it" confirms a decision', async () => {
    const { decision } = await ala.post(`/api/agents/decisions/${keep['id']}/confirm`, {});
    assert(decision['status'] === 'confirmed', `status ${decision['status']}`);
    return `${keep['source']} ${decision['chosenKey']} → confirmed`;
  });

  await check('decide and report: "Change to" delivers a revision turn paid by the clicker, a second click gets 409', async () => {
    const res = await ala.post(`/api/agents/decisions/${change['id']}/change`, { key: 'A', text: 'We already run Redis.', requestId: crypto.randomUUID() });
    // first click wins: a different second click, while the revision runs, is refused
    await ala.post(`/api/agents/decisions/${change['id']}/change`, { key: 'B', requestId: crypto.randomUUID() }, 409);
    assert(res['payer']?.['id'] === ala.user['id'], `payer ${JSON.stringify(res['payer'])}`);
    assert(['turn', 'new_run'].includes(res['delivery']), `delivery ${res['delivery']}`);
    const revisionRunId = res['revisionRunId'] as string;
    assert(revisionRunId, 'no revision run');
    const after = await waitUntil(
      'the change applied',
      async () => {
        const d = ((await decisionsOf(runId))['decisions'] as Json[]).find((x) => x['id'] === change['id']);
        if (d?.['status'] === 'failed') throw new Error(`revision failed: ${JSON.stringify(d['change'] ?? {}).slice(0, 300)}`);
        return d?.['status'] === 'applied' ? d : null;
      },
      180_000,
    );
    const revision = (await runOf(revisionRunId))['run'] as Json;
    assert(revision['actingUserId'] === ala.user['id'], `revision acting user ${revision['actingUserId']}`);
    assert(String(revision['prompt'] ?? '').includes('changed your decision'), `revision prompt: ${String(revision['prompt']).slice(0, 200)}`);
    return `${res['delivery']} (run ${revisionRunId.slice(0, 8)}), ${after['change']?.['key'] ?? 'A'} applied, payer ${res['payer']['name']}`;
  });

  await check('decide and report: the flow budget parks the run (flow_budget), "Continue" resumes it', async () => {
    const prompt = [hive('request_decision', { question: 'Which port?', options: [{ label: '8080', recommended: true }, { label: '9090' }], reason: 'The default of the tool.' }), 'wait:60'].join(
      '\n',
    );
    const { run } = await ala.post(`/api/agents/${agent['id']}/runs`, { prompt, longFlow: longFlow({ ...budget, maxUnreviewedDecisions: 1 }) }, 201);
    const pause = await waitUntil(
      'flow budget pause',
      async () => {
        const d = await runOf(run.id);
        if (d['run']['finishedAt']) throw new Error(`run finished: ${d['run']['status']} ${d['run']['result'] ?? d['run']['error'] ?? ''}`);
        if (d['run']['status'] !== 'blocked') return null;
        const p = (await ala.get(`/api/agents/runs/${run.id}/limit-pause`))['pause'] as Json | null;
        return p && p['status'] === 'pending' ? p : null;
      },
      90_000,
    );
    assert(pause['reason'] === 'flow_budget', `pause reason ${pause['reason']}`);
    await ala.post(`/api/agents/limit-pauses/${pause['id']}/decide`, { action: 'continue' });
    const d = await finished(run.id);
    assert(d['run']['status'] === 'succeeded', `resumed run ${d['run']['status']}: ${d['run']['error'] ?? ''}`);
    const settled = (await ala.get(`/api/agents/limit-pauses/${pause['id']}`))['pause'] as Json;
    assert(settled['status'] === 'continued', `pause ${settled['status']}`);
    return `blocked on flow_budget → continued → ${d['run']['status']}`;
  });

  await check('decide and report: a workflow decision point takes the recommended edge and records a workflow_node decision', async () => {
    const node = (id: string, kind: string, config: Json = {}, label = id) => ({ id, kind, label, position: { x: 0, y: 0 }, config });
    const edge = (source: string, target: string, label?: string) => ({ id: `${source}->${target}`, source, target, ...(label ? { label } : {}) });
    // the fake CLI answers the `reply:` line of the context (`\\n` = newline): the recommendation of option B
    const recommendation = `reply:Checked both ways.\\n\`\`\`json\\n${JSON.stringify({ choice: 'B', reason: 'The careful path fits a release day.', impact: 'reversible' })}\\n\`\`\``;
    const graph = {
      nodes: [
        node('start', 'start'),
        node('pick', 'decision', { question: `Which way for the release (${RUN})?`, agentId: agent['id'], context: recommendation }, 'Pick a way'),
        node('end_a', 'end', {}, 'Simple path done'),
        node('end_b', 'end', {}, 'Careful path done'),
      ],
      edges: [edge('start', 'pick'), edge('pick', 'end_a', 'Keep it simple'), edge('pick', 'end_b', 'Be careful')],
    };
    const { workflow } = await ala.post('/api/workflows', { name: `Decide ${RUN}`, graph }, 201);
    await ala.put(`/api/workflows/${workflow.id}/long-flow`, { longFlow: longFlow() });
    const { run } = await ala.post(`/api/workflows/${workflow.id}/runs`, {}, 201);
    const runOfWf = (id: string) => ala.get(`/api/workflows/runs/${id}`);
    const stepOf = (d: Json, nodeId: string) =>
      ((d['run']['steps'] as Json[]).filter((x) => x['nodeId'] === nodeId).sort((a, b) => Number(b['attempt']) - Number(a['attempt']))[0] ?? null) as Json | null;
    const done = await waitUntil(
      'workflow run settled',
      async () => {
        const d = await runOfWf(run.id);
        return ['succeeded', 'failed', 'cancelled', 'blocked'].includes(d['run']['status']) ? d : null;
      },
      120_000,
    );
    const pick = stepOf(done, 'pick');
    assert(done['run']['status'] === 'succeeded', `workflow run ${done['run']['status']}: ${JSON.stringify(pick?.['output'] ?? {}).slice(0, 300)}`);
    const out = (pick?.['output'] ?? {}) as Json;
    assert(out['decidedBy'] === 'agent' && out['choice'] === 'B' && out['mode'] === 'decide_and_report', `decision step ${JSON.stringify(out).slice(0, 300)}`);
    assert(out['edgeId'] === 'pick->end_b', `the run took the edge ${String(out['edgeId'])}`);
    const recorded = ((await decisionsOf(String(out['agentRunId'])))['decisions'] as Json[]).find((x) => x['id'] === out['agentDecisionId']);
    assert(recorded?.['source'] === 'workflow_node' && recorded['workflowRunId'] === run.id && recorded['chosenKey'] === 'B', `decision ${JSON.stringify(recorded).slice(0, 300)}`);
    pages.push(['decide-and-report-workflow', `/workflows/runs/${run.id}`]);

    // "Change to" on the node's decision: a revision run of the workflow, started (and paid) by the clicker
    const res = await ala.post(`/api/agents/decisions/${recorded['id']}/change`, { key: 'A', requestId: crypto.randomUUID() });
    assert(res['delivery'] === 'workflow_revision' && res['revisionWorkflowRunId'], `delivery ${res['delivery']} ${res['revisionWorkflowRunId']}`);
    assert(res['payer']?.['id'] === ala.user['id'], `payer ${JSON.stringify(res['payer'])}`);
    const revision = await waitUntil(
      'revision run settled',
      async () => {
        const d = await runOfWf(String(res['revisionWorkflowRunId']));
        return ['succeeded', 'failed', 'cancelled', 'blocked'].includes(d['run']['status']) ? d : null;
      },
      120_000,
    );
    assert(revision['run']['status'] === 'succeeded', `revision ${revision['run']['status']}`);
    const revOf = (revision['run']['revisionOf'] ?? {}) as Json;
    assert(revOf['runId'] === run.id && revOf['nodeId'] === 'pick' && revOf['key'] === 'A' && revOf['previousKey'] === 'B', `revisionOf ${JSON.stringify(revOf)}`);
    assert(revision['run']['startedBy']?.['id'] === ala.user['id'], `revision started by ${JSON.stringify(revision['run']['startedBy'])}`);
    const revPick = (stepOf(revision, 'pick')?.['output'] ?? {}) as Json;
    assert(revPick['choice'] === 'A' && revPick['decidedBy'] === 'person' && revPick['edgeId'] === 'pick->end_a', `revision decision step ${JSON.stringify(revPick).slice(0, 300)}`);
    const applied = await waitUntil('the workflow change applied', async () => {
      const d = ((await decisionsOf(String(out['agentRunId'])))['decisions'] as Json[]).find((x) => x['id'] === recorded['id']);
      return d?.['status'] === 'applied' ? d : null;
    });
    return `B (recommended) recorded as workflow_node, changed to A → revision run ${String(res['revisionWorkflowRunId']).slice(0, 8)} (${applied['status']})`;
  });

  await check('decide and report: a personal API token cannot switch the mode on (403)', async () => {
    const { token } = await ala.post('/api/me/tokens', { name: `decide ${RUN}` });
    const res = await fetch(`${BASE}/api/agents/${agent['id']}/runs`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'x-hive-org': ala.orgId, 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'hi', longFlow: longFlow() }),
    });
    const text = await res.text();
    assert(res.status === 403, `HTTP ${res.status}: ${text.slice(0, 200)}`);
    return '403';
  });
}

// ---------------------------------------------------------------------------------------------
// UI screenshots (optional): playwright + system Chrome
// ---------------------------------------------------------------------------------------------

async function screenshots(dir: string, email: string, project: Json): Promise<void> {
  const { mkdirSync } = await import('node:fs');
  mkdirSync(dir, { recursive: true });
  let chromium: typeof import('playwright').chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    fail('screenshots', 'playwright is not installed');
    return;
  }
  const browser = await chromium.launch({ channel: process.env['SMOKE_CHROME_CHANNEL'] ?? 'chrome', headless: true, args: ['--use-angle=gl-egl'] });
  const errors: string[] = [];
  try {
    for (const scheme of ['light', 'dark'] as const) {
      for (const viewport of [
        { width: 1440, height: 900, tag: 'desktop' },
        { width: 390, height: 844, tag: 'phone' },
      ]) {
        const context = await browser.newContext({ colorScheme: scheme, viewport, deviceScaleFactor: 1 });
        const page = await context.newPage();
        page.on('pageerror', (e) => errors.push(`${scheme}/${viewport.tag}: ${e.message}`));
        // dev login through the API sets the session cookie in this context
        const res = await page.request.post(`${BASE}/auth/dev-login`, { data: { email, name: 'Ala Smoke' } });
        assert(res.ok(), `dev-login in browser: ${res.status()}`);
        for (const [name, path] of [
          ['chat', '/chat'],
          ['tasks', `/tasks?projectId=${project['id']}`],
          ['marketplace', '/marketplace'],
          ['workflows', '/workflows'],
          ['knowledge', '/knowledge'],
          ['automations', '/automations'],
          ['agents', '/agents'],
          ['marketplace-item', '/marketplace/item/agent/code-reviewer'],
          ['settings', '/settings'],
          ...pages,
        ] as const) {
          await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
          await page.waitForTimeout(400);
          const overflow = (await page.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1')) as boolean;
          if (overflow) errors.push(`${name} ${scheme}/${viewport.tag}: horizontal overflow`);
          await page.screenshot({ path: `${dir}/${name}-${viewport.tag}-${scheme}.png` });
        }
        // Inbox: open an item (its conversation scrolls into view) and click every filter tab:
        // Chromium's scrollIntoView returns a Promise, which once crashed the view on a re-render
        if (pages.some(([n]) => n === 'inbox')) {
          await page.goto(`${BASE}/dashboard?tab=inbox`, { waitUntil: 'networkidle' });
          const first = page.locator('[role="listbox"] [role="option"] button').first();
          if (await first.count()) await first.click();
          await page.waitForTimeout(300);
          for (const label of ['Mentions', 'Threads', 'Needs a decision', 'Agent activity', 'Reminders', 'Drafts', 'Projekt', 'All']) {
            const tab = page.getByRole('tab', { name: new RegExp(`^${label}`) }).first();
            if (!(await tab.count())) continue;
            await tab.click();
            await page.waitForTimeout(250);
            if (await page.getByText('Something went wrong').count()) {
              errors.push(`inbox tab "${label}" ${scheme}/${viewport.tag}: error screen`);
              break;
            }
          }
        }
        await context.close();
      }
    }
    if (errors.length) fail('UI screenshots', errors.join('; '));
    else ok('UI screenshots', dir);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
