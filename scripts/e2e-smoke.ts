/**
 * End-to-end smoke test of a running Hive server (HTTP + WebSocket, optionally the UI in Chrome).
 *
 *   node scripts/e2e-smoke.ts                       # against http://127.0.0.1:3560
 *   HIVE_URL=http://127.0.0.1:3571 node scripts/e2e-smoke.ts
 *   node scripts/e2e-smoke.ts --screenshots /tmp/hive-shots   # + Playwright (headless Chrome)
 *
 * Requirements: the server runs with ALLOW_DEV_LOGIN=1 and the first dev user of the script
 * (SMOKE_ADMIN, default ala@smoke.test) is an owner/admin of the org — i.e. run it against a
 * fresh database. Agent steps run without a connected Claude account, so they are expected to
 * fail *cleanly* (step failed with a message, run not crashed); the workflow part then completes
 * the agent step by hand and approves the first gate.
 *
 * Exit code 0 = all checks passed. Every check prints one line.
 */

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

function ok(name: string, detail = ''): void {
  passed++;
  console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
}

function fail(name: string, err: unknown): void {
  failures++;
  console.log(`  ✗ ${name}: ${err instanceof Error ? err.message : String(err)}`);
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
    assert(res.ok, `dev-login ${this.email}: HTTP ${res.status} (czy serwer ma ALLOW_DEV_LOGIN=1?)`);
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

  get = (p: string, expect?: number) => this.req('GET', p, undefined, expect);
  post = (p: string, b: unknown = {}, expect?: number) => this.req('POST', p, b, expect);
  patch = (p: string, b: unknown, expect?: number) => this.req('PATCH', p, b, expect);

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

/** POST /mcp (streamable HTTP, stateless) — returns the JSON-RPC result. */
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
    : text
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .pop() ?? '{}';
  const msg = JSON.parse(payload) as Json;
  assert(!msg['error'], `/mcp ${method}: ${JSON.stringify(msg['error'])}`);
  return msg['result'];
}

// ---------------------------------------------------------------------------------------------
// scenario
// ---------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  console.log(`Hive smoke test → ${BASE} (run ${RUN})`);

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
  assert(role === 'owner' || role === 'admin', `${ADMIN_EMAIL} must be an org admin (is ${role}) — use a fresh database`);
  ok('dev login (3 users)', `${ala.name} = ${role}`);

  await ala.connect();
  await bartek.connect();
  ok('websocket connected (2 users)');

  const project = (
    await ala.post('/api/projects', { name: `Smoke ${RUN}`, slug: `smoke-${RUN}`, description: 'Projekt testu e2e' }, 201)
  )['project'] as Json;
  ok('create project', project['slug']);

  // ---- chat: public channel ---------------------------------------------------------------
  let rootId = '';
  const pub = await check('public channel + realtime messages + thread', async () => {
    const { channel } = await ala.post('/api/chat/channels', { name: `smoke-${RUN}`, kind: 'public', projectId: project['id'] }, 201);
    await bartek.post(`/api/chat/channels/${channel.id}/join`);
    const body = `Logowanie Google nie działa w desktopie (${RUN})`;
    const { message } = await ala.post(`/api/chat/channels/${channel.id}/messages`, { body }, 201);
    rootId = message.id;
    await bartek.waitEvent('chat.message.created', (p) => p['message']?.id === message.id);
    const { message: reply } = await bartek.post(`/api/chat/channels/${channel.id}/messages`, { body: 'Potwierdzam — błąd 500 po przekierowaniu', threadId: message.id }, 201);
    await ala.waitEvent('chat.message.created', (p) => p['message']?.id === reply.id);
    bartek.send({ t: 'typing', channelId: channel.id, threadId: null });
    const thread = await ala.get(`/api/chat/messages/${message.id}/thread`);
    assert(thread['replies']?.length === 1, 'thread should have one reply');
    return `#${channel.name}`;
  });

  // ---- chat: private channel --------------------------------------------------------------
  await check('private channel (member sees, outsider does not)', async () => {
    const { channel } = await ala.post(
      '/api/chat/channels',
      { name: `tajny-${RUN}`, kind: 'private', members: [{ kind: 'user', id: bartek.user['id'] }] },
      201,
    );
    const { message } = await ala.post(`/api/chat/channels/${channel.id}/messages`, { body: 'Tylko dla nas' }, 201);
    await bartek.waitEvent('chat.message.created', (p) => p['message']?.id === message.id);
    await cezary.get(`/api/chat/channels/${channel.id}/messages`, 404);
    const browse = await cezary.get('/api/chat/channels/browse');
    assert(!JSON.stringify(browse).includes(channel.id), 'outsider can see the private channel in browse');
    return `#${channel.name}`;
  });

  // ---- chat: DM ---------------------------------------------------------------------------
  await check('direct message realtime', async () => {
    const { channel } = await ala.post('/api/chat/dms', { members: [{ kind: 'user', id: bartek.user['id'] }] }, 201);
    const { message } = await ala.post(`/api/chat/channels/${channel.id}/messages`, { body: `Cześć Bartek (${RUN})` }, 201);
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
      assert(transcript.includes('Logowanie Google') && transcript.includes('błąd 500'), `transcript missing messages: ${transcript.slice(0, 200)}`);
      assert(t.links?.some((l: Json) => l['kind'] === 'message'), 'task should link back to the message');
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
      assert(board['tasks'].some((t: Json) => t['id'] === task!['id'] && t['status'] === 'in_progress'), 'board does not reflect the move');
      return board['columns'].map((c: Json) => c['key']).join(' → ');
    });
  }

  // ---- marketplace ------------------------------------------------------------------------
  await check('install Code Reviewer (with dependencies)', async () => {
    const plan = await ala.get('/api/marketplace/items/agent/code-reviewer/plan');
    const res = await ala.post('/api/marketplace/installations', { kind: 'agent', slug: 'code-reviewer' }, 201);
    const installed = (await ala.get('/api/marketplace/installations'))['installations'] as Json[];
    const has = (kind: string, slug: string) => installed.some((i) => i['kind'] === kind && i['slug'] === slug);
    for (const [k, s] of [['agent', 'code-reviewer'], ['skill', 'review-checklist'], ['skill', 'security-review'], ['app', 'github']] as const) {
      assert(has(k, s), `${k}:${s} not installed`);
    }
    // the agent itself is created by the agents module from the marketplace.installed event
    await waitUntil('agent code-reviewer created', async () => ((await ala.get('/api/agents'))['agents'] as Json[]).some((a) => a['slug'] === 'code-reviewer'));
    return `${res['steps'].length} kroków planu (${(plan['steps'] ?? plan['plan'] ?? []).length} w podglądzie)`;
  });

  // ---- workflow with an approval gate -----------------------------------------------------
  await check('Feature delivery: agent fails cleanly, gate reached and approved', async () => {
    await ala.post('/api/marketplace/installations', { kind: 'workflow', slug: 'feature-delivery' }, 201);
    const def = await waitUntil('feature-delivery definition', async () => {
      const { workflows } = await ala.get('/api/workflows');
      return (workflows as Json[]).find((w) => w['slug'] === 'feature-delivery' || w['sourceRef']?.startsWith('feature-delivery@'));
    });
    const runTask = task ?? (await ala.post('/api/tasks', { projectId: project['id'], title: `Workflow ${RUN}` }, 201))['task'];
    const { run } = await ala.post(`/api/workflows/${def['id']}/runs`, { taskId: runTask['id'], projectId: project['id'] }, 201);
    pages.push(['workflow-run', `/workflows/runs/${run.id}`], ['workflow-editor', `/workflows/${def['id']}`], ['task', `/tasks/${runTask['id']}`]);
    // 1) the first agent step needs a Claude account → must fail cleanly (not crash)
    const failed = await waitUntil('requirements step failed', async () => {
      const d = await ala.get(`/api/workflows/runs/${run.id}`);
      const step = (d['run']['steps'] as Json[]).find((s) => s['nodeId'] === 'requirements');
      return step && step['status'] === 'failed' ? d : null;
    });
    const step = (failed['run']['steps'] as Json[]).find((s) => s['nodeId'] === 'requirements')!;
    assert(typeof step['error'] === 'string' && step['error'].length > 0, 'failed step has no error message');
    ok('  agent step failed cleanly', String(step['error']).slice(0, 90));
    // 2) a human completes the step by hand → the run continues to the first gate
    await ala.post(`/api/workflows/runs/${run.id}/steps/requirements/complete`, {
      output: `# PRD\n\nLogowanie przez Google w desktopie (${RUN}).\n\n- MUST: przekierowanie hive://auth działa (Given/When/Then)`,
      comment: 'Uzupełnione ręcznie (smoke test)',
    });
    const gated = await waitUntil('gate_requirements blocked', async () => {
      const d = await ala.get(`/api/workflows/runs/${run.id}`);
      const gate = (d['run']['steps'] as Json[]).find((s) => s['nodeId'] === 'gate_requirements');
      return gate && gate['status'] === 'blocked' && d['run']['status'] === 'blocked' ? d : null;
    });
    assert((gated['artifacts'] as Json[]).some((a) => a['name'] === 'prd'), 'manual result was not saved as the prd artifact');
    const pending = (await ala.get('/api/workflows/approvals/pending'))['approvals'] as Json[];
    assert(pending.some((a) => a['runId'] === run.id), 'gate not in my pending approvals');
    // 3) approve → next step (plan agent) starts (and fails without Claude)
    await ala.post(`/api/workflows/runs/${run.id}/approvals/gate_requirements`, { decision: 'approve', comment: 'OK' });
    const after = await waitUntil('plan step started', async () => {
      const d = await ala.get(`/api/workflows/runs/${run.id}`);
      const gate = (d['run']['steps'] as Json[]).find((s) => s['nodeId'] === 'gate_requirements');
      const plan = (d['run']['steps'] as Json[]).find((s) => s['nodeId'] === 'plan');
      // without a Claude account the plan agent fails too → the run ends as failed (retry possible)
      return gate?.['status'] === 'succeeded' && plan?.['status'] === 'failed' && d['run']['status'] === 'failed' ? d : null;
    });
    return `run ${after['run']['status']}, ${after['artifacts']?.length ?? 0} artefakt(y)`;
  });

  // ---- knowledge + MCP --------------------------------------------------------------------
  await check('knowledge doc: create, full-text search, MCP', async () => {
    const word = `kolibrowy${RUN}`;
    const { doc } = await ala.post(
      '/api/knowledge/docs',
      { scope: { kind: 'org' }, type: 'adr', title: `ADR: logowanie desktop ${RUN}`, body: `Decyzja: deep link hive://auth. Słowo kluczowe ${word}.`, tags: ['auth'] },
      201,
    );
    const search = await bartek.get(`/api/knowledge/search?q=${encodeURIComponent(word)}`);
    const hits = (search['hits'] ?? search['results'] ?? []) as Json[];
    assert(hits.some((h) => (h['doc']?.id ?? h['id']) === doc.id), `search did not find the doc: ${JSON.stringify(search).slice(0, 200)}`);
    const { token } = await bartek.post('/api/me/tokens', { name: `smoke ${RUN}` });
    const init = await mcp(token, bartek.orgId, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'hive-smoke', version: '1' } });
    assert(init['serverInfo'], 'MCP initialize without serverInfo');
    const tools = await mcp(token, bartek.orgId, 'tools/list', {}, 2);
    assert((tools['tools'] as Json[]).some((t) => t['name'] === 'search_knowledge'), 'MCP has no search_knowledge');
    const found = await mcp(token, bartek.orgId, 'tools/call', { name: 'search_knowledge', arguments: { query: word } }, 3);
    assert(JSON.stringify(found).includes(doc.id) || JSON.stringify(found).includes(word) || JSON.stringify(found).includes('ADR'), `MCP search did not return the doc: ${JSON.stringify(found).slice(0, 300)}`);
    // the MCP endpoint never accepts the browser cookie / anonymous calls
    const anon = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert(anon.status === 401, `anonymous /mcp should be 401 (is ${anon.status})`);
    return `${hits.length} trafień, MCP ${init['serverInfo']['name']}`;
  });

  // ---- automation -------------------------------------------------------------------------
  await check('create automation + manual run', async () => {
    const { channel } = await ala.post('/api/chat/channels', { name: `auto-${RUN}`, kind: 'public' }, 201);
    const { automation } = await ala.post(
      '/api/automations',
      {
        name: `Powitanie ${RUN}`,
        projectId: project['id'],
        enabled: true,
        trigger: { kind: 'schedule', cron: '0 9 * * 1-5', timezone: 'Europe/Warsaw', preset: { type: 'weekdays', time: '09:00' } },
        actions: [{ kind: 'post_message', channelId: channel.id, body: 'Dzień dobry! Automatyzacja {{now}}' }],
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
    assert((messages as Json[]).some((m) => String(m['body']).startsWith('Dzień dobry!')), 'automation message not posted');
    return `następne uruchomienie ${automation['nextRunAt']}`;
  });

  ala.close();
  bartek.close();

  if (SHOTS_DIR) await screenshots(SHOTS_DIR, ala.email, project);

  console.log(`\n${passed} ok, ${failures} failed`);
  process.exit(failures ? 1 : 0);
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
      for (const viewport of [{ width: 1440, height: 900, tag: 'desktop' }, { width: 390, height: 844, tag: 'phone' }]) {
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
