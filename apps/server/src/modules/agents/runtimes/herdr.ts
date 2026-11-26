import { createConnection, type Socket } from 'node:net';
import { join } from 'node:path';
import type { TerminalHandle, TerminalRuntime, TerminalRuntimeStatus } from '@hive/plugin-sdk';

/**
 * EXPERIMENTAL herdr-core (`hc`) terminal runtime (PLAN §11) — off by default.
 *
 * Talks JSON-RPC 2.0 over the hc unix socket in plain mode (one message per line; see
 * ~/refs/herdr-core/schema/hc.openrpc.json): `hello`, `terminal.run`, `terminal.send`,
 * `terminal.wait`, `terminal.read`, `terminal.interrupt`, `terminal.kill`. Program status words
 * (OSC 7501: working / blocked / done / idle / error) map onto Hive agent statuses.
 *
 * Enable with HIVE_EXPERIMENTAL_HERDR=1 (socket: $HC_SOCKET or $XDG_RUNTIME_DIR/herdr-core/default.sock).
 * Not wired into agent runs yet: the run manager keeps using the Agent SDK runtime.
 */

export const HERDR_PROTOCOL_GENERATION = 1;

export function herdrEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return ['1', 'true', 'yes'].includes((env['HIVE_EXPERIMENTAL_HERDR'] ?? '').toLowerCase());
}

export function defaultHerdrSocket(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env['HC_SOCKET']) return env['HC_SOCKET'];
  if (env['XDG_RUNTIME_DIR']) return join(env['XDG_RUNTIME_DIR'], 'herdr-core', 'default.sock');
  return null;
}

/** herdr status word → Hive runtime status */
export function mapHerdrStatus(word: string | null | undefined, exited = false, exitCode: number | null = null): TerminalRuntimeStatus {
  if (exited) return exitCode === 0 || exitCode === null ? 'exited' : 'error';
  switch ((word ?? '').toLowerCase()) {
    case 'working':
      return 'working';
    case 'blocked':
      return 'blocked';
    case 'done':
      return 'done';
    case 'error':
      return 'error';
    default:
      return 'idle';
  }
}

export class HerdrRpcError extends Error {
  readonly code: number;
  readonly kind: string | null;
  constructor(code: number, message: string, kind: string | null) {
    super(message);
    this.name = 'HerdrRpcError';
    this.code = code;
    this.kind = kind;
  }
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: NodeJS.Timeout;
}

/** Line-delimited JSON-RPC 2.0 client over a unix socket. */
export class HerdrClient {
  readonly #path: string;
  #socket: Socket | null = null;
  #buffer = '';
  #nextId = 1;
  readonly #pending = new Map<number, Pending>();
  #connecting: Promise<Socket> | null = null;

  constructor(socketPath: string) {
    this.#path = socketPath;
  }

  async #connect(): Promise<Socket> {
    if (this.#socket && !this.#socket.destroyed) return this.#socket;
    this.#connecting ??= new Promise<Socket>((resolve, reject) => {
      const socket = createConnection(this.#path);
      socket.setEncoding('utf8');
      socket.once('connect', () => {
        this.#socket = socket;
        this.#connecting = null;
        resolve(socket);
      });
      socket.once('error', (err) => {
        this.#connecting = null;
        reject(err);
      });
      socket.on('data', (chunk: string) => this.#onData(chunk));
      socket.on('close', () => {
        this.#socket = null;
        for (const [id, p] of this.#pending) {
          clearTimeout(p.timer);
          p.reject(new Error('Połączenie z herdr-core zostało zamknięte'));
          this.#pending.delete(id);
        }
      });
    });
    const socket = await this.#connecting;
    if (!this.#greeted.has(socket)) {
      // handshake (plain mode)
      this.#greeted.add(socket);
      await this.#request(socket, 'hello', { generation: HERDR_PROTOCOL_GENERATION, features: [], framed: false }, 10_000);
    }
    return socket;
  }

  readonly #greeted = new WeakSet<Socket>();

  #onData(chunk: string): void {
    this.#buffer += chunk;
    let nl: number;
    while ((nl = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, nl).trim();
      this.#buffer = this.#buffer.slice(nl + 1);
      if (!line) continue;
      let msg: { id?: number; result?: unknown; error?: { code: number; message: string; data?: { kind?: string } } };
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof msg.id !== 'number') continue; // notifications are not used yet
      const p = this.#pending.get(msg.id);
      if (!p) continue;
      this.#pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new HerdrRpcError(msg.error.code, msg.error.message, msg.error.data?.kind ?? null));
      else p.resolve(msg.result);
    }
  }

  async call<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<T> {
    return this.#request<T>(await this.#connect(), method, params, timeoutMs);
  }

  #request<T>(socket: Socket, method: string, params: Record<string, unknown>, timeoutMs: number): Promise<T> {
    const id = this.#nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`herdr-core: przekroczono czas (${method})`));
      }, timeoutMs);
      this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  close(): void {
    this.#socket?.end();
    this.#socket = null;
  }
}

export function createHerdrRuntime(opts: { socketPath: string; client?: HerdrClient }): TerminalRuntime {
  const client = opts.client ?? new HerdrClient(opts.socketPath);
  return {
    kind: 'terminal',
    experimental: true,
    async available() {
      try {
        await client.call('server.status', {}, 3000);
        return true;
      } catch {
        return false;
      }
    },
    async start(input) {
      const res = await client.call<{ address: string }>('terminal.run', {
        argv: input.argv,
        cwd: input.cwd,
        env: input.env ?? {},
        labels: { app: 'hive', ...(input.labels ?? {}) },
        ...(input.name ? { name: input.name } : {}),
        keep: false,
      });
      return { id: res.address };
    },
    async send(t: TerminalHandle, text: string) {
      await client.call('terminal.send', { terminal: t.id, text });
    },
    async wait(t: TerminalHandle, o = {}) {
      const res = await client.call<{ ended: boolean; reason?: string; status: string | null; exit_code: number | null }>(
        'terminal.wait',
        { terminal: t.id, timeout: (o.timeoutMs ?? 600_000) / 1000 },
        (o.timeoutMs ?? 600_000) + 10_000,
      );
      // ended=false: timeout check-in; reason "exit": the program is gone
      return { status: mapHerdrStatus(res.status, res.reason === 'exit', res.exit_code), ended: res.ended, exitCode: res.exit_code ?? null };
    },
    async read(t: TerminalHandle, lines = 200) {
      return (await client.call<{ text: string }>('terminal.read', { terminal: t.id, lines })).text;
    },
    async interrupt(t: TerminalHandle) {
      await client.call('terminal.interrupt', { terminal: t.id });
    },
    async kill(t: TerminalHandle) {
      await client.call('terminal.kill', { terminal: t.id });
    },
    async close() {
      client.close();
    },
  };
}
