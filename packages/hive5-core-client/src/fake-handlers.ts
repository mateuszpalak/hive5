import { randomUUID } from 'node:crypto';
import { CORE_ERROR, CORE_PROTOCOL_VERSION, type CoreEvent, type CoreMethod, type EventsSubscribeParams } from './protocol.ts';
import { clone, now, RpcFailure, type FakeState } from './fake-state.ts';
import { restartCore } from './fake-agent.ts';
import { KEYS, termInput } from './fake-terminal.ts';
import { sessionHandlers } from './fake-session-handlers.ts';
import type { Connection, FakeMethodTable, FakeParams, FakeReply } from './fake-types.ts';

function hello(st: FakeState, conn: Connection, p: FakeParams): FakeReply<'server.hello'> {
  if (p['protocol'] !== CORE_PROTOCOL_VERSION) throw new RpcFailure(CORE_ERROR.unauthorized, 'protocol_mismatch', `Unsupported protocol ${String(p['protocol'])}`);
  conn.hello = true;
  const o = st.opts;
  return {
    result: {
      protocol: CORE_PROTOCOL_VERSION,
      version: o.version,
      daemonId: st.daemonId,
      startedAt: st.startedAt,
      features: ['agent', 'terminal', 'approvals', 'replay', 'runner', ...o.extraFeatures],
      connectionId: conn.id,
      ...(o.contractRevision === null ? {} : { contractRevision: o.contractRevision, capabilities: [...o.capabilities] }),
    },
  };
}

function terminalInput(st: FakeState, conn: Connection, p: FakeParams): FakeReply<'terminal.input'> {
  const s = st.get(p);
  if (!s.terminal) throw new RpcFailure(CORE_ERROR.invalidState, 'not_terminal', 'This is not a terminal session');
  if (s.terminal.exited) throw new RpcFailure(CORE_ERROR.invalidState, 'session_exited', 'The terminal has exited');
  const controller = s.session.terminal!.controller;
  if (controller && controller !== conn.id) throw new RpcFailure(CORE_ERROR.invalidState, 'not_controller', 'Another client controls the terminal');
  let data = typeof p['data'] === 'string' ? p['data'] : typeof p['dataBase64'] === 'string' ? Buffer.from(p['dataBase64'], 'base64').toString('utf8') : '';
  for (const key of (p['keys'] ?? []) as string[]) data += KEYS[key] ?? '';
  termInput(st, s, data);
  return { result: { ok: true } };
}

function terminalResize(st: FakeState, _conn: Connection, p: FakeParams): FakeReply<'terminal.resize'> {
  const s = st.get(p);
  if (!s.terminal) throw new RpcFailure(CORE_ERROR.invalidState, 'not_terminal', 'This is not a terminal session');
  s.session.terminal!.cols = Number(p['cols']);
  s.session.terminal!.rows = Number(p['rows']);
  return { result: { ok: true } };
}

function subscribe(st: FakeState, conn: Connection, p: FakeParams): FakeReply<'events.subscribe'> {
  const params = p as EventsSubscribeParams;
  const subscriptionId = `sub_${randomUUID().slice(0, 8)}`;
  const fromSeq = params.fromSeq;
  let replay: CoreEvent[] = [];
  if (fromSeq !== undefined) {
    const oldest = st.journal[0]?.seq ?? st.seq + 1;
    if (fromSeq < oldest - 1) throw new RpcFailure(CORE_ERROR.replayGap, 'replay_gap', 'Events after this number are no longer available', { oldestSeq: oldest });
    replay = st.journal.filter((e) => e.seq > fromSeq && st.matches(params, e));
  }
  const filter: EventsSubscribeParams = { ...params };
  delete filter.fromSeq;
  return {
    result: { subscriptionId, headSeq: st.seq, replayed: replay.length },
    after: () => {
      for (const event of replay) st.notify(conn, 'event', { subscriptionId, event });
      conn.subscriptions.set(subscriptionId, filter);
    },
  };
}

function unsubscribe(_st: FakeState, conn: Connection, p: FakeParams): FakeReply<'events.unsubscribe'> {
  const id = String(p['subscriptionId'] ?? '');
  if (!conn.subscriptions.delete(id)) throw new RpcFailure(CORE_ERROR.notFound, 'subscription_not_found', 'No such subscription');
  return { result: { ok: true } };
}

function mergeMap(current: Record<string, string>, patch: unknown): Record<string, string> {
  const next = { ...current };
  for (const [k, v] of Object.entries((patch ?? {}) as Record<string, string | null>)) {
    if (v === null) delete next[k];
    else next[k] = v;
  }
  return next;
}

function configureRunner(st: FakeState, _conn: Connection, p: FakeParams): FakeReply<'runner.configure'> {
  st.runner = {
    ...st.runner,
    server: String(p['server'] ?? ''),
    projects: mergeMap(st.runner.projects, p['projects']),
    repos: mergeMap(st.runner.repos ?? {}, p['repos']),
    state: p['enable'] === false ? 'disabled' : 'online',
    connectedAt: p['enable'] === false ? null : now(),
    lastError: null,
  };
  return { result: { runner: clone(st.runner) } };
}

function disableRunner(st: FakeState, _conn: Connection, p: FakeParams): FakeReply<'runner.disable'> {
  st.runner = { ...st.runner, state: 'disabled', connectedAt: null, ...(p['forget'] === true ? { server: null, deviceId: null, projects: {}, repos: {} } : {}) };
  return { result: { runner: clone(st.runner) } };
}

export function methodNotFound(method: string): RpcFailure {
  return new RpcFailure(CORE_ERROR.methodNotFound, 'method_not_found', `Method not found: ${method}`);
}

const unsupported = (method: CoreMethod) => (): never => {
  throw methodNotFound(method);
};

export const FAKE_METHODS = {
  'server.hello': hello,
  'server.status': (st) => ({ result: st.info() }),
  'server.stop': (st) => ({ result: { stopping: true }, after: () => void restartCore(st) }),
  'rpc.discover': (st) => ({ result: { openrpc: '1.3.2', info: { title: 'hive5-core (fake)', version: st.opts.version }, methods: [] } }),
  ...sessionHandlers,
  'terminal.input': terminalInput,
  'terminal.resize': terminalResize,
  'events.subscribe': subscribe,
  'events.unsubscribe': unsubscribe,
  'runner.status': (st) => ({ result: { runner: clone(st.runner) } }),
  'runner.configure': configureRunner,
  'runner.disable': disableRunner,
  'providers.report': (st) => ({ result: { requested: st.runner.state !== 'disabled' } }),
  'providers.limits': (st) => ({ result: { requested: st.runner.state !== 'disabled' } }),
  'herdr.status': unsupported('herdr.status'),
  'herdr.sessions': unsupported('herdr.sessions'),
  'herdr.read': unsupported('herdr.read'),
  'herdr.attach': unsupported('herdr.attach'),
  'herdr.input': unsupported('herdr.input'),
  'herdr.resize': unsupported('herdr.resize'),
  'herdr.detach': unsupported('herdr.detach'),
  'herdr.configure': unsupported('herdr.configure'),
  'claude.sessions': unsupported('claude.sessions'),
  'claude.read': unsupported('claude.read'),
  'judge.run': unsupported('judge.run'),
  'review.git': unsupported('review.git'),
  'repo.clone': unsupported('repo.clone'),
  'repo.clone.cancel': unsupported('repo.clone.cancel'),
} satisfies FakeMethodTable;

export function fakeHandler(method: string): FakeMethodTable[CoreMethod] {
  if (!Object.hasOwn(FAKE_METHODS, method)) throw methodNotFound(method);
  return FAKE_METHODS[method as CoreMethod];
}
