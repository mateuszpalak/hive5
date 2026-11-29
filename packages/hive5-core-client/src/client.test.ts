import { mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CoreRpcError, Hive5CoreClient } from './client.ts';
import { FakeCore, type FakeAgentScript } from './fake.ts';
import { CORE_ERROR, type CoreEvent, type CoreEventMap } from './protocol.ts';

let dir: string;
let socketPath: string;
const clients: Hive5CoreClient[] = [];
const cores: FakeCore[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hive5-core-client-'));
  socketPath = join(dir, 'hive5-core.sock');
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  await Promise.all(cores.splice(0).map((c) => c.close()));
  await rm(dir, { recursive: true, force: true });
});

function fake(opts: ConstructorParameters<typeof FakeCore>[0] = {}): FakeCore {
  const core = new FakeCore(opts);
  cores.push(core);
  return core;
}

async function client(core: FakeCore, extra: Partial<Parameters<typeof Hive5CoreClient.connect>[0]> = {}): Promise<Hive5CoreClient> {
  const c = await Hive5CoreClient.connect({ connect: () => core.connect(), clientName: 'test', clientVersion: '1.0.0', ...extra });
  clients.push(c);
  return c;
}

/** collect events of a subscription; `until` resolves when an event matches */
function collector() {
  const events: CoreEvent[] = [];
  const waiters: { pred: (e: CoreEvent) => boolean; resolve: (e: CoreEvent) => void }[] = [];
  return {
    events,
    onEvent: (e: CoreEvent) => {
      events.push(e);
      for (const w of [...waiters])
        if (w.pred(e)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(e);
        }
    },
    until(pred: (e: CoreEvent) => boolean, timeoutMs = 3000): Promise<CoreEvent> {
      const hit = events.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('event not received')), timeoutMs);
        waiters.push({ pred, resolve: (e) => (clearTimeout(t), resolve(e)) });
      });
    },
  };
}

const turnFinished = (e: CoreEvent): e is CoreEvent<'agent.turn.finished'> => e.type === 'agent.turn.finished';
const isStatus = (status: string) => (e: CoreEvent) => e.type === 'session.status' && (e.data as CoreEventMap['session.status']).status === status;
const statusOf = (events: CoreEvent[], sessionId: string) => events.filter((e): e is CoreEvent<'session.status'> => e.type === 'session.status' && e.sessionId === sessionId).map((e) => e.data.status);

describe('Hive5CoreClient + FakeCore', () => {
  it('connects over a unix socket and performs the hello handshake', async () => {
    const core = fake({ version: '9.9.9' });
    await core.listen(socketPath);
    const c = await Hive5CoreClient.connect({ socketPath, clientName: 'test', clientVersion: '1.0.0' });
    clients.push(c);
    expect(c.hello.version).toBe('9.9.9');
    expect(c.hello.features).toContain('approvals');
    const status = await c.status();
    expect(status.protocol).toBe(1);
    expect(status.sessions.total).toBe(0);
  });

  it('requires server.hello before anything else', async () => {
    const core = fake();
    await core.listen(socketPath);
    const reply = await new Promise<Record<string, unknown>>((resolve) => {
      const s = createConnection(socketPath, () => s.write('{"jsonrpc":"2.0","id":1,"method":"session.list"}\n'));
      s.on('data', (d) => {
        resolve(JSON.parse(d.toString()) as Record<string, unknown>);
        s.destroy();
      });
    });
    expect(reply['error']).toMatchObject({ code: CORE_ERROR.unauthorized, data: { reason: 'hello_required' } });
  });

  it('runs an agent turn and streams events with increasing seq', async () => {
    const core = fake();
    const c = await client(core);
    const col = collector();
    await c.subscribe({ onEvent: col.onEvent });
    const { session, created } = await c.startSession({ kind: 'agent', cwd: '/work/repo', labels: { 'hive.runId': 'r1' }, agent: { prompt: 'cześć', permissionMode: 'full' } });
    expect(created).toBe(true);
    const done = (await col.until(turnFinished)) as CoreEvent<'agent.turn.finished'>;
    expect(done.data).toMatchObject({ status: 'succeeded', result: 'Echo: cześć', turn: 1 });
    await col.until(isStatus('done'));
    const seqs = col.events.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    const messages = col.events.filter((e) => e.type === 'agent.event').map((e) => (e.data as CoreEventMap['agent.event']).event);
    expect(messages).toContainEqual({ type: 'message', text: 'Echo: cześć' });
    expect(statusOf(col.events, session.id)).toEqual(['working', 'done']);
    const acked = await c.ack(session.id);
    expect(acked.status).toBe('idle');
    const listed = await c.listSessions({ labels: { 'hive.runId': 'r1' } });
    expect(listed.map((s) => s.id)).toEqual([session.id]);
    expect((await c.listSessions({ labels: { 'hive.runId': 'other' } })).length).toBe(0);
    const transcript = await c.read({ sessionId: session.id, format: 'transcript' });
    expect(transcript).toMatchObject({ format: 'transcript' });
    expect(transcript.format === 'transcript' && transcript.text).toContain('Echo: cześć');
  });

  it('blocks on ask-first approvals until session.approve', async () => {
    const script: FakeAgentScript = async (t) => {
      const r = await t.requestApproval({ tool: 'Bash', input: { command: 'rm -rf build' }, title: 'Bash: rm -rf build' });
      return { result: r.decision === 'allow' ? 'usunięto' : `odmowa: ${r.message}` };
    };
    const core = fake({ agentScript: script });
    const c = await client(core);
    const col = collector();
    await c.subscribe({ onEvent: col.onEvent });
    const { session } = await c.startSession({ kind: 'agent', cwd: '/w', agent: { prompt: 'sprzątnij', permissionMode: 'ask_first' } });
    const req = (await col.until((e) => e.type === 'approval.requested')) as CoreEvent<'approval.requested'>;
    expect(req.data.approval).toMatchObject({ tool: 'Bash', title: 'Bash: rm -rf build', sessionId: session.id });
    const blocked = await c.getSession(session.id);
    expect(blocked.status).toBe('blocked');
    expect(blocked.pendingApprovals).toHaveLength(1);

    await c.approve({ sessionId: session.id, requestId: req.data.approval.requestId, decision: 'deny', message: 'Nie teraz', decidedBy: 'user:ala' });
    const done = (await col.until(turnFinished)) as CoreEvent<'agent.turn.finished'>;
    expect(done.data.result).toBe('odmowa: Nie teraz');
    await col.until(isStatus('done'));
    expect(statusOf(col.events, session.id)).toEqual(['working', 'blocked', 'working', 'done']);
    const resolved = col.events.find((e) => e.type === 'approval.resolved') as CoreEvent<'approval.resolved'>;
    expect(resolved.data).toMatchObject({ decision: 'deny', decidedBy: 'user:ala' });

    const again = await c.approve({ sessionId: session.id, requestId: req.data.approval.requestId, decision: 'allow' }).catch((e: unknown) => e);
    expect(again).toBeInstanceOf(CoreRpcError);
    expect((again as CoreRpcError).reason).toBe('already_decided');
  });

  it('steers a running turn, queues follow-ups and interrupts', async () => {
    const script: FakeAgentScript = async (t) => {
      if (t.input === 'czekaj') {
        const steer = await t.nextSteer();
        return { result: `steer: ${steer}` };
      }
      if (t.input === 'długo') {
        await t.sleep(10_000);
        return { result: 'nie powinno' };
      }
      return { result: `ok: ${t.input}` };
    };
    const core = fake({ agentScript: script });
    const c = await client(core);
    const col = collector();
    await c.subscribe({ onEvent: col.onEvent });
    const { session } = await c.startSession({ kind: 'agent', cwd: '/w', agent: { prompt: 'czekaj', permissionMode: 'full' } });
    await col.until((e) => e.type === 'agent.turn.started');
    const queued = await c.send({ sessionId: session.id, text: 'potem', mode: 'queue' });
    expect(queued.queued).toBe(true);
    await c.steer(session.id, 'w lewo');
    await col.until((e) => turnFinished(e) && e.data.turn === 2);
    const finished = col.events.filter(turnFinished).map((e) => e.data.result);
    expect(finished).toEqual(['steer: w lewo', 'ok: potem']);

    await c.send({ sessionId: session.id, text: 'długo' });
    await col.until((e) => e.type === 'agent.turn.started' && (e.data as CoreEventMap['agent.turn.started']).input === 'długo');
    await c.interrupt(session.id, 'stop');
    const cancelled = (await col.until((e) => turnFinished(e) && e.data.status === 'cancelled')) as CoreEvent<'agent.turn.finished'>;
    expect(cancelled.data.turn).toBe(3);
    const s = await c.getSession(session.id);
    expect(s).toMatchObject({ status: 'idle', statusReason: 'interrupted' });
  });

  it('replays missed events after reconnecting with fromSeq, without duplicates', async () => {
    const core = fake();
    await core.listen(socketPath);
    const connect = () => Hive5CoreClient.connect({ socketPath, clientName: 'test', clientVersion: '1' }).then((c) => (clients.push(c), c));
    const c1 = await connect();
    const col1 = collector();
    const sub = await c1.subscribe({ onEvent: col1.onEvent });
    const { session } = await c1.startSession({ kind: 'agent', cwd: '/w', agent: { prompt: 'jeden', permissionMode: 'full' } });
    await col1.until(turnFinished);
    const cursor = sub.lastSeq;
    await c1.close();

    // events while nobody listens
    const c2 = await connect();
    await c2.send({ sessionId: session.id, text: 'dwa' });
    await core.waitForEvent('agent.turn.finished', (e) => e.data.turn === 2);

    const col3 = collector();
    const c3 = await connect();
    const sub3 = await c3.subscribe({ fromSeq: cursor, onEvent: col3.onEvent });
    await col3.until((e) => turnFinished(e) && e.data.turn === 2);
    expect(col3.events[0]!.seq).toBe(cursor + 1);
    expect(col3.events.every((e) => e.seq > cursor)).toBe(true);
    expect(sub3.lastSeq).toBe(core.headSeq);
  });

  it('reconnects automatically and resumes subscriptions from the last seq', async () => {
    const core = fake();
    const c = await client(core, { reconnect: { initialDelayMs: 10, maxDelayMs: 50 } });
    const col = collector();
    const sub = await c.subscribe({ onEvent: col.onEvent });
    const { session } = await c.startSession({ kind: 'agent', cwd: '/w', agent: { prompt: 'a', permissionMode: 'full' } });
    await col.until(turnFinished);

    const reconnected = new Promise((r) => c.once('reconnect', r));
    core.dropConnections();
    await reconnected;
    await c.send({ sessionId: session.id, text: 'b' });
    await col.until((e) => turnFinished(e) && e.data.turn === 2);
    const finished2 = col.events.find((e) => turnFinished(e) && e.data.turn === 2)!;
    await col.until((e) => isStatus('done')(e) && e.seq > finished2.seq);
    const seqs = col.events.map((e) => e.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(sub.lastSeq).toBe(core.headSeq);
  });

  it('reports a replay gap when the journal no longer has the requested events', async () => {
    const core = fake({ journalLimit: 5 });
    const c = await client(core);
    await c.startSession({ kind: 'agent', cwd: '/w', agent: { prompt: 'x', permissionMode: 'full' } });
    await core.waitForEvent('agent.turn.finished');
    let gap: { requestedSeq: number; oldestSeq: number | null } | null = null;
    const sub = await c.subscribe({ fromSeq: 0, onEvent: () => {}, onGap: (g) => (gap = g) });
    expect(gap).toEqual({ requestedSeq: 0, oldestSeq: core.journal[0]!.seq });
    expect(sub.lastSeq).toBe(core.headSeq);
  });

  it('marks turns interrupted by a daemon restart and resumes them with recoveryPrompt', async () => {
    const script: FakeAgentScript = async (t) => {
      if (t.mode === 'recovery') return { result: 'wznowiono' };
      await t.sleep(10_000);
      return {};
    };
    const core = fake({ agentScript: script });
    const c = await client(core, { reconnect: { initialDelayMs: 10 } });
    const col = collector();
    await c.subscribe({ onEvent: col.onEvent });
    const { session } = await c.startSession({ kind: 'agent', cwd: '/w', agent: { prompt: 'pracuj', permissionMode: 'full', recoveryPrompt: 'Kontynuuj przerwaną pracę.' } });
    await col.until((e) => e.type === 'agent.turn.started');
    const reconnected = new Promise((r) => c.once('reconnect', r));
    await core.restart();
    await reconnected;
    await col.until((e) => turnFinished(e) && e.data.turn === 2);
    expect(col.events.filter(turnFinished).map((e) => e.data.status)).toEqual(['interrupted', 'succeeded']);
    expect((await c.getSession(session.id)).status).toBe('done');
  });

  it('drives terminal sessions: attach, input, screen, takeover, exit', async () => {
    const core = fake();
    const a = await client(core);
    const b = await client(core);
    const { session } = await a.startSession({ kind: 'terminal', cwd: '/w', terminal: { cols: 100, rows: 10 } });
    const output: string[] = [];
    let detachedReason: string | null = null;
    const att = await a.attach(session.id, { mode: 'control', onOutput: (d) => output.push(d.toString('utf8')), onDetached: (r) => (detachedReason = r) });
    expect(att.screen?.lines.at(-1)).toBe('$');
    await a.terminalInput({ sessionId: session.id, data: 'echo hej', keys: ['Enter'] });
    const screen = await a.read({ sessionId: session.id, format: 'screen' });
    expect(screen.format === 'screen' && screen.screen.lines).toContain('echo hej');
    expect(output.join('')).toContain('echo hej');

    const denied = await b.terminalInput({ sessionId: session.id, data: 'x' }).catch((e: unknown) => e);
    expect((denied as CoreRpcError).reason).toBe('not_controller');
    const notForced = await b.attach(session.id, { mode: 'control' }).catch((e: unknown) => e);
    expect((notForced as CoreRpcError).reason).toBe('not_controller');
    await b.attach(session.id, { mode: 'control', force: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(detachedReason).toBe('taken_over');
    await b.terminalInput({ sessionId: session.id, data: 'exit\r' });
    const exited = await b.getSession(session.id);
    expect(exited).toMatchObject({ lifecycle: 'exited', status: 'done' });
    expect(exited.terminal?.exitCode).toBe(0);
  });

  it('maps daemon errors to CoreRpcError with codes and reasons', async () => {
    const core = fake({ workspaceRoots: ['/data/workspaces'] });
    const c = await client(core);
    const notFound = await c.getSession('s_missing').catch((e: unknown) => e);
    expect(notFound).toBeInstanceOf(CoreRpcError);
    expect(notFound).toMatchObject({ code: CORE_ERROR.notFound, reason: 'session_not_found' });

    const forbidden = await c.startSession({ kind: 'terminal', cwd: '/etc' }).catch((e: unknown) => e);
    expect(forbidden).toMatchObject({ code: CORE_ERROR.forbiddenPath, reason: 'cwd_forbidden' });

    const env = await c.startSession({ kind: 'terminal', cwd: '/data/workspaces/t1', env: { DATABASE_URL: 'postgres://x' } }).catch((e: unknown) => e);
    expect(env).toMatchObject({ code: CORE_ERROR.invalidParams, reason: 'invalid_env' });

    const first = await c.startSession({ kind: 'agent', cwd: '/data/workspaces/t1', idempotencyKey: 'run-1', agent: { permissionMode: 'read_only' } });
    const second = await c.startSession({ kind: 'agent', cwd: '/data/workspaces/t1', idempotencyKey: 'run-1', agent: { permissionMode: 'read_only' } });
    expect(second).toMatchObject({ created: false, session: { id: first.session.id } });

    const unknown = await (c.call as (m: string) => Promise<unknown>)('nope.nothing').catch((e: unknown) => e);
    expect(unknown).toMatchObject({ code: CORE_ERROR.methodNotFound });
  });

  it('times out slow calls and rejects pending calls on disconnect', async () => {
    const core = fake({ latencyMs: 200 });
    const c = await Hive5CoreClient.connect({ connect: () => core.connect(), clientName: 't', clientVersion: '1', requestTimeoutMs: 1000 });
    clients.push(c);
    const slow = await c.call('session.list', undefined, { timeoutMs: 20 }).catch((e: unknown) => e);
    expect(slow).toMatchObject({ code: CORE_ERROR.timeout });
    const pending = c.call('session.list');
    core.dropConnections();
    await expect(pending).rejects.toMatchObject({ message: expect.stringContaining('hive5-core connection') });
    expect(c.connected).toBe(false);
  });
});
