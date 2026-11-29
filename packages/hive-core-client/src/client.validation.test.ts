import { duplexPair, type Duplex } from 'node:stream';
import { CORE_CAPABILITIES, CORE_CONTRACT_REVISION } from '@hive/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { CLIENT_ERROR, CoreFrameError, CoreIncompatibleError, CoreRpcError, HiveCoreClient, type CoreClientLogger } from './client.ts';
import { FakeCore } from './fake.ts';
import { NdjsonDecoder } from './ndjson.ts';
import type { CoreEvent } from './protocol.ts';

/** PLQ-424: the client validates every frame and never lets a malformed one reach its callers. */

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

interface Request {
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

const session = {
  id: 's_1',
  kind: 'agent',
  name: null,
  labels: {},
  status: 'idle',
  statusReason: null,
  lifecycle: 'running',
  cwd: '/w',
  pid: 1,
  createdAt: 't',
  updatedAt: 't',
  endedAt: null,
  lastSeq: 1,
  isolation: { uid: null, sandbox: 'none', envKeys: [] },
  pendingApprovals: [],
  agent: null,
  terminal: null,
};

function hello(extra: Record<string, unknown> = {}) {
  return {
    protocol: 1,
    version: '9.9.9',
    daemonId: 'd1',
    startedAt: 't',
    features: ['agent'],
    connectionId: 'c1',
    contractRevision: CORE_CONTRACT_REVISION,
    capabilities: [...CORE_CAPABILITIES],
    ...extra,
  };
}

/** A daemon double that answers with whatever the test scripts, including garbage. */
class ScriptedCore {
  readonly #server: Duplex;
  readonly #client: Duplex;
  readonly requests: Request[] = [];
  handler: (req: Request) => unknown = () => ({ ok: true });
  helloResult: Record<string, unknown> = hello();

  constructor() {
    const [a, b] = duplexPair();
    this.#client = a;
    this.#server = b;
    const decoder = new NdjsonDecoder();
    b.on('data', (chunk: Buffer) => {
      for (const line of decoder.push(chunk)) {
        const req = JSON.parse(line) as Request;
        this.requests.push(req);
        const result = req.method === 'server.hello' ? this.helloResult : this.handler(req);
        if (result !== undefined) this.send({ jsonrpc: '2.0', id: req.id, result });
      }
    });
  }

  stream(): Duplex {
    return this.#client;
  }

  send(frame: unknown): void {
    this.line(JSON.stringify(frame));
  }

  line(text: string): void {
    this.#server.write(`${text}\n`);
  }
}

function silentLogger(): CoreClientLogger & { messages: string[] } {
  const messages: string[] = [];
  return { messages, warn: (m) => void messages.push(m) };
}

async function connect(core: ScriptedCore, extra: Partial<Parameters<typeof HiveCoreClient.connect>[0]> = {}) {
  const logger = silentLogger();
  const client = await HiveCoreClient.connect({ connect: () => core.stream(), clientName: 'test', clientVersion: '1', logger, ...extra });
  cleanup.push(() => client.close());
  const frameErrors: CoreFrameError[] = [];
  client.on('frameError', (e) => frameErrors.push(e));
  return { client, logger, frameErrors };
}

const tick = () => new Promise((r) => setTimeout(r, 20));

async function subscribed(core: ScriptedCore) {
  core.handler = (req) => (req.method === 'events.subscribe' ? { subscriptionId: 'sub_1', headSeq: 0, replayed: 0 } : { ok: true });
  const c = await connect(core);
  const events: CoreEvent[] = [];
  await c.client.subscribe({ fromSeq: 0, onEvent: (e) => events.push(e) });
  return { ...c, events };
}

const event = (seq: number, type: string, data: unknown) => ({ jsonrpc: '2.0', method: 'event', params: { subscriptionId: 'sub_1', event: { seq, ts: 't', sessionId: 's_1', type, data } } });

describe('frame validation', () => {
  it('drops a line that is not JSON and keeps working', async () => {
    const core = new ScriptedCore();
    const { client, frameErrors, logger } = await connect(core);
    core.line('{not json');
    core.send({ jsonrpc: '2.0', id: 'x', bogus: true });
    await tick();
    expect(frameErrors.map((e) => e.kind)).toEqual(['invalid-json', 'invalid-frame']);
    expect(logger.messages).toHaveLength(2);
    core.handler = () => ({ ok: true });
    await expect(client.call('session.detach', { attachmentId: 'a' })).resolves.toEqual({ ok: true });
  });

  it('delivers valid events, drops malformed ones and ignores unknown types', async () => {
    const core = new ScriptedCore();
    const { events, frameErrors } = await subscribed(core);
    core.send(event(1, 'session.status', { status: 'working', previous: 'idle', reason: null, lifecycle: 'running' }));
    core.send(event(2, 'session.status', { status: 'teleporting', previous: 'idle', reason: null, lifecycle: 'running' }));
    core.send({ jsonrpc: '2.0', method: 'event', params: { subscriptionId: 'sub_1', event: { ts: 't', type: 'session.removed', data: {} } } });
    core.send(event(3, 'session.teleported', {}));
    core.send(event(4, 'agent.event', { turn: 1, event: { type: 'hologram' } }));
    core.send(event(5, 'agent.event', { turn: 1, event: { type: 'text_delta', text: 'hej' } }));
    core.send({ jsonrpc: '2.0', method: 'workspace.changed', params: { anything: 1 } });
    await tick();
    expect(events.map((e) => e.seq)).toEqual([1, 5]);
    expect(frameErrors.map((e) => [e.kind, e.method])).toEqual([
      ['invalid-notification', 'event'],
      ['invalid-notification', 'event'],
    ]);
    expect(frameErrors[0]!.issues).toContain('status');
    expect(frameErrors[0]!.message).not.toContain('teleporting');
  });

  it('drops malformed terminal output and detach notifications', async () => {
    const core = new ScriptedCore();
    core.handler = (req) => (req.method === 'session.attach' ? { attachmentId: 'a_1', session, screen: null } : { ok: true });
    const { client, frameErrors } = await connect(core);
    const output: string[] = [];
    const detached: string[] = [];
    await client.attach('s_1', { onOutput: (b) => output.push(b.toString()), onDetached: (r) => detached.push(r) });
    core.send({ jsonrpc: '2.0', method: 'terminal.output', params: { attachmentId: 'a_1', sessionId: 's_1', outputSeq: 'one', dataBase64: 'aGk=' } });
    core.send({ jsonrpc: '2.0', method: 'terminal.output', params: { attachmentId: 'a_1', sessionId: 's_1', outputSeq: 1, dataBase64: 'aGk=' } });
    core.send({ jsonrpc: '2.0', method: 'session.detached', params: { attachmentId: 'a_1', sessionId: 's_1', reason: 'gone fishing' } });
    core.send({ jsonrpc: '2.0', method: 'session.detached', params: { attachmentId: 'a_1', sessionId: 's_1', reason: 'exited' } });
    await tick();
    expect(output).toEqual(['hi']);
    expect(detached).toEqual(['exited']);
    expect(frameErrors).toHaveLength(2);
  });

  it('rejects a call whose result does not match the protocol with a typed error', async () => {
    const core = new ScriptedCore();
    const { client, frameErrors } = await connect(core);
    core.handler = () => ({ session: { ...session, status: 'confused' } });
    const err = await client.getSession('s_1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreRpcError);
    expect((err as CoreRpcError).code).toBe(CLIENT_ERROR.invalidResponse);
    expect((err as CoreRpcError).reason).toBe('invalid_response');
    expect(frameErrors.map((e) => [e.kind, e.method])).toEqual([['invalid-result', 'session.get']]);
    core.handler = () => ({ session });
    await expect(client.getSession('s_1')).resolves.toMatchObject({ id: 's_1' });
  });

  it('keeps unknown fields of an additive change', async () => {
    const core = new ScriptedCore();
    const { client } = await connect(core);
    core.handler = () => ({ session: { ...session, teleport: { ready: true } } });
    await expect(client.getSession('s_1')).resolves.toMatchObject({ teleport: { ready: true } });
  });
});

describe('hello and contract revision', () => {
  it('sends its revision and reads the daemon contract', async () => {
    const core = new ScriptedCore();
    const { client } = await connect(core);
    expect(core.requests[0]?.params).toMatchObject({ protocol: 1, contractRevision: CORE_CONTRACT_REVISION });
    expect(client.contract?.revision).toBe(CORE_CONTRACT_REVISION);
    expect(client.contract?.capabilities?.has('json-schema')).toBe(true);
    expect(client.incompatibility).toBeNull();
  });

  it('accepts a daemon built before PLQ-424 (no contract fields) as revision 0 with unknown capabilities', async () => {
    const core = new FakeCore({ contractRevision: null });
    cleanup.push(() => core.close());
    const client = await HiveCoreClient.connect({ connect: () => core.connect(), clientName: 'test', clientVersion: '1', logger: silentLogger() });
    cleanup.push(() => client.close());
    expect(client.hello.contractRevision).toBeUndefined();
    expect(client.contract).toEqual({ protocol: 1, revision: 0, capabilities: null });
  });

  it('refuses a daemon older than the minimum revision: „Hive5 Core wymaga aktualizacji”', async () => {
    const core = new FakeCore({ contractRevision: null, version: '0.1.0' });
    cleanup.push(() => core.close());
    const err = await HiveCoreClient.connect({
      connect: () => core.connect(),
      clientName: 'test',
      clientVersion: '1',
      logger: silentLogger(),
      requirements: { protocol: 1, revision: 2, minRevision: 2 },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreIncompatibleError);
    const e = err as CoreIncompatibleError;
    expect(e.compatibility).toEqual({ status: 'core-outdated', reason: 'revision', core: 0, required: 2 });
    expect(e.message).toBe('Hive5 Core wymaga aktualizacji — zainstalowana wersja 0.1.0 jest starsza, niż potrzebuje ta aplikacja.');
    expect(e.reason).toBe('contract_mismatch');
  });

  it('refuses a newer contract revision and another protocol', async () => {
    const newer = new ScriptedCore();
    newer.helloResult = hello({ contractRevision: CORE_CONTRACT_REVISION + 1 });
    const err = await connect(newer).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreIncompatibleError);
    expect((err as CoreIncompatibleError).compatibility.status).toBe('client-outdated');
    expect((err as CoreIncompatibleError).message).toContain('Aplikacja Hive5 wymaga aktualizacji');

    const other = new ScriptedCore();
    other.helloResult = hello({ protocol: 2 });
    const err2 = await connect(other).catch((e: unknown) => e);
    expect((err2 as CoreIncompatibleError).compatibility).toMatchObject({ status: 'client-outdated', reason: 'protocol' });
    expect((err2 as CoreIncompatibleError).reason).toBe('protocol_mismatch');
  });

  it('treats a malformed hello as an invalid response, not a crash', async () => {
    const core = new ScriptedCore();
    core.helloResult = { protocol: 1, version: 3 };
    const err = await connect(core).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreRpcError);
    expect((err as CoreRpcError).code).toBe(CLIENT_ERROR.invalidResponse);
  });
});
