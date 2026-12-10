import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import { duplexPair, type Duplex } from 'node:stream';
import { CORE_CAPABILITIES, CORE_CONTRACT_REVISION } from '@hive/contracts';
import { LineTooLongError, NdjsonDecoder } from './ndjson.ts';
import { CORE_ERROR, type CoreEvent, type CoreEventType, type CoreSession, type JsonRpcId } from './protocol.ts';
import { clone, FakeState, RpcFailure } from './fake-state.ts';
import { restartCore } from './fake-agent.ts';
import { releaseControl } from './fake-terminal.ts';
import { fakeHandler } from './fake-handlers.ts';
import type { Connection, FakeAgentScript, FakeCoreOptions } from './fake-types.ts';

export type { FakeAgentScript, FakeCoreOptions, FakeTurnContext, FakeTurnOutcome } from './fake-types.ts';

const defaultScript: FakeAgentScript = async (t) => {
  const reply = `Echo: ${t.input}`;
  t.text(reply);
  return { status: 'succeeded', result: reply, usage: { inputTokens: t.input.length, outputTokens: reply.length } };
};

export class FakeCore {
  readonly #st: FakeState;
  #servers: Server[] = [];
  readonly calls: { method: string; params: unknown }[] = [];

  constructor(options: FakeCoreOptions = {}) {
    this.#st = new FakeState({
      agentScript: options.agentScript ?? defaultScript,
      journalLimit: options.journalLimit ?? 100_000,
      version: options.version ?? '0.0.0-fake',
      workspaceRoots: options.workspaceRoots ?? [],
      maxSessions: options.maxSessions ?? 64,
      latencyMs: options.latencyMs ?? 0,
      extraFeatures: options.extraFeatures ?? [],
      contractRevision: options.contractRevision === undefined ? CORE_CONTRACT_REVISION : options.contractRevision,
      capabilities: options.capabilities ?? CORE_CAPABILITIES,
    });
  }

  connect(): Duplex {
    const [client, server] = duplexPair();
    this.#accept(server);
    return client;
  }

  async listen(path: string): Promise<Server> {
    const server = createServer((socket) => this.#accept(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => resolve());
    });
    this.#servers.push(server);
    return server;
  }

  dropConnections(): void {
    this.#st.dropConnections();
  }

  restart(): Promise<void> {
    return restartCore(this.#st);
  }

  async close(): Promise<void> {
    for (const s of this.#st.sessions.values()) s.agent?.abort?.abort(new Error('shutdown'));
    this.dropConnections();
    await Promise.all(this.#servers.map((srv) => new Promise<void>((r) => srv.close(() => r()))));
    this.#servers = [];
  }

  get headSeq(): number {
    return this.#st.seq;
  }

  get journal(): readonly CoreEvent[] {
    return this.#st.journal;
  }

  sessions(): CoreSession[] {
    return [...this.#st.sessions.values()].map((s) => clone(s.session));
  }

  get connectionCount(): number {
    return this.#st.connections.size;
  }

  waitForEvent<K extends CoreEventType>(type: K, pred: (e: CoreEvent<K>) => boolean = () => true, timeoutMs = 5000): Promise<CoreEvent<K>> {
    const waiters = this.#st.waiters;
    const found = this.#st.journal.find((e) => e.type === type && pred(e as CoreEvent<K>)) as CoreEvent<K> | undefined;
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(waiter);
        reject(new Error(`FakeCore: no ${type} event within ${timeoutMs} ms`));
      }, timeoutMs);
      const waiter = (e: CoreEvent) => {
        if (e.type === type && pred(e as CoreEvent<K>)) {
          clearTimeout(timer);
          waiters.delete(waiter);
          resolve(e as CoreEvent<K>);
        }
      };
      waiters.add(waiter);
    });
  }

  #accept(stream: Duplex): void {
    const st = this.#st;
    const conn: Connection = { id: `c_${randomUUID().slice(0, 8)}`, stream, hello: false, subscriptions: new Map(), attachments: new Map() };
    st.connections.add(conn);
    const decoder = new NdjsonDecoder();
    stream.on('data', (chunk: Buffer) => {
      let lines: string[];
      try {
        lines = decoder.push(chunk);
      } catch (err) {
        if (err instanceof LineTooLongError) {
          st.write(conn, { jsonrpc: '2.0', id: null, error: { code: CORE_ERROR.invalidRequest, message: err.message, data: { reason: 'line_too_long' } } });
          stream.end();
          st.connections.delete(conn);
        }
        return;
      }
      for (const line of lines) void this.#onLine(conn, line);
    });
    const drop = () => {
      st.connections.delete(conn);
      for (const [attachmentId, a] of conn.attachments) releaseControl(st, a.sessionId, conn, attachmentId);
    };
    stream.on('close', drop);
    stream.on('error', drop);
  }

  async #onLine(conn: Connection, line: string): Promise<void> {
    const st = this.#st;
    let msg: { jsonrpc?: unknown; id?: JsonRpcId | null; method?: unknown; params?: unknown };
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      st.write(conn, { jsonrpc: '2.0', id: null, error: { code: CORE_ERROR.parseError, message: 'Parse error', data: { reason: 'parse_error' } } });
      return;
    }
    if (Array.isArray(msg)) {
      st.write(conn, { jsonrpc: '2.0', id: null, error: { code: CORE_ERROR.invalidRequest, message: 'Batches are not supported', data: { reason: 'batch_unsupported' } } });
      return;
    }
    const id = msg.id ?? null;
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      st.write(conn, { jsonrpc: '2.0', id, error: { code: CORE_ERROR.invalidRequest, message: 'Invalid request', data: { reason: 'invalid_request' } } });
      return;
    }
    this.calls.push({ method: msg.method, params: msg.params });
    if (st.opts.latencyMs) await new Promise((r) => setTimeout(r, st.opts.latencyMs));
    try {
      if (msg.method !== 'server.hello' && !conn.hello) throw new RpcFailure(CORE_ERROR.unauthorized, 'hello_required', 'server.hello must be the first call');
      const { result, after } = fakeHandler(msg.method)(st, conn, (msg.params ?? {}) as Record<string, unknown>);
      if (id !== null) st.write(conn, { jsonrpc: '2.0', id, result });
      after?.();
    } catch (err) {
      if (id === null) return;
      if (err instanceof RpcFailure) st.write(conn, { jsonrpc: '2.0', id, error: { code: err.code, message: err.message, data: { reason: err.reason, ...err.extra } } });
      else st.write(conn, { jsonrpc: '2.0', id, error: { code: CORE_ERROR.internal, message: err instanceof Error ? err.message : String(err), data: { reason: 'internal' } } });
    }
  }
}
