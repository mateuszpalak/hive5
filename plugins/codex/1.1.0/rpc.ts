import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

/**
 * JSON-RPC peer of `codex app-server` over stdio (one JSON object per line; the app-server omits
 * the `"jsonrpc": "2.0"` member). Codex sends three kinds of messages: responses to our requests,
 * notifications (`turn/started`, `item/agentMessage/delta` …) and server requests that expect an
 * answer (`item/commandExecution/requestApproval`, `item/tool/call` …).
 */

export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };
type Rec = Record<string, unknown>;

export interface RpcNotification {
  method: string;
  params: Rec;
}

export interface RpcServerRequest {
  id: string | number;
  method: string;
  params: Rec;
}

export class CodexRpcError extends Error {
  override name = 'CodexRpcError';
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** the process ended (or could not start) while requests were pending */
export class CodexExitedError extends Error {
  override name = 'CodexExitedError';
}

/** one stdout line longer than this is dropped (a broken frame, never a valid message) */
const MAX_LINE = 16 * 1024 * 1024;
/** last stderr bytes kept for error messages */
const STDERR_TAIL = 8 * 1024;

export interface SpawnSpec {
  bin: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface PeerHandlers {
  onNotification?(n: RpcNotification): void;
  /** answer a server request; a thrown error becomes a JSON-RPC error response */
  onRequest?(r: RpcServerRequest): Promise<unknown>;
  onExit?(info: { code: number | null; signal: string | null; stderr: string }): void;
}

const asRec = (v: unknown): Rec => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});

export class AppServerPeer {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #pending = new Map<number, { resolve: (v: Rec) => void; reject: (e: Error) => void }>();
  readonly #handlers: PeerHandlers;
  #nextId = 1;
  #buf = '';
  #stderr = '';
  #exited: { code: number | null; signal: string | null } | null = null;
  readonly exited: Promise<void>;

  constructor(spec: SpawnSpec, handlers: PeerHandlers = {}) {
    this.#handlers = handlers;
    this.#child = spawn(spec.bin, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      // own process group: interrupting / killing reaches the commands Codex started
      detached: process.platform !== 'win32',
    });
    this.#child.stdout.setEncoding('utf8');
    this.#child.stderr.setEncoding('utf8');
    this.#child.stdout.on('data', (chunk: string) => this.#onData(chunk));
    this.#child.stderr.on('data', (chunk: string) => {
      this.#stderr = (this.#stderr + chunk).slice(-STDERR_TAIL);
    });
    this.#child.stdin.on('error', () => {
      /* EPIPE after exit: reported through the exit handler */
    });
    this.exited = new Promise((resolve) => {
      const done = (code: number | null, signal: string | null) => {
        if (this.#exited) return;
        this.#exited = { code, signal };
        const err = new CodexExitedError(this.exitMessage());
        for (const p of this.#pending.values()) p.reject(err);
        this.#pending.clear();
        this.#handlers.onExit?.({ code, signal, stderr: this.#stderr });
        resolve();
      };
      this.#child.once('error', (err: NodeJS.ErrnoException) => {
        this.#stderr += err.code === 'ENOENT' ? `nie znaleziono programu ${spec.bin}` : String(err.message);
        done(null, null);
      });
      this.#child.once('close', (code, signal) => done(code, signal));
    });
  }

  get pid(): number | undefined {
    return this.#child.pid;
  }

  get alive(): boolean {
    return this.#exited === null;
  }

  /** human readable reason of the exit (with the last stderr lines, secrets stripped) */
  exitMessage(): string {
    const lines = redact(this.#stderr).trim().split('\n').slice(-5).join('\n');
    const how = this.#exited?.signal ? `sygnał ${this.#exited.signal}` : `kod ${this.#exited?.code ?? '?'}`;
    return `Proces Codex zakończył się (${how})${lines ? `: ${lines}` : ''}`;
  }

  request<T = Rec>(method: string, params: unknown, timeoutMs = 0): Promise<T> {
    if (this.#exited) return Promise.reject(new CodexExitedError(this.exitMessage()));
    const id = this.#nextId++;
    return new Promise<T>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.#pending.delete(id);
          reject(new CodexRpcError(-32008, `Codex nie odpowiedział na ${method} w ${Math.round(timeoutMs / 1000)} s`));
        }, timeoutMs);
        timer.unref?.();
      }
      this.#pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.#write({ id, method, params: params ?? null });
    });
  }

  notify(method: string, params?: unknown): void {
    this.#write(params === undefined ? { method } : { method, params });
  }

  #write(msg: unknown): void {
    if (this.#exited) return;
    this.#child.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  #onData(chunk: string): void {
    this.#buf += chunk;
    let nl: number;
    while ((nl = this.#buf.indexOf('\n')) >= 0) {
      const line = this.#buf.slice(0, nl).replace(/\r$/, '');
      this.#buf = this.#buf.slice(nl + 1);
      if (line.trim()) this.#onLine(line);
    }
    if (this.#buf.length > MAX_LINE) this.#buf = '';
  }

  #onLine(line: string): void {
    let msg: Rec;
    try {
      msg = asRec(JSON.parse(line));
    } catch {
      return;
    }
    const id = msg['id'];
    const method = typeof msg['method'] === 'string' ? msg['method'] : null;
    if (method && (typeof id === 'number' || typeof id === 'string')) {
      void this.#answer({ id, method, params: asRec(msg['params']) });
      return;
    }
    if (method) {
      this.#handlers.onNotification?.({ method, params: asRec(msg['params']) });
      return;
    }
    if (typeof id !== 'number') return;
    const p = this.#pending.get(id);
    if (!p) return;
    this.#pending.delete(id);
    if (msg['error']) {
      const e = asRec(msg['error']);
      p.reject(new CodexRpcError(typeof e['code'] === 'number' ? e['code'] : -32603, typeof e['message'] === 'string' ? e['message'] : 'Błąd Codex'));
    } else p.resolve(asRec(msg['result']));
  }

  async #answer(r: RpcServerRequest): Promise<void> {
    if (!this.#handlers.onRequest) {
      this.#write({ id: r.id, error: { code: -32601, message: `Nieobsługiwane żądanie ${r.method}` } });
      return;
    }
    try {
      const result = await this.#handlers.onRequest(r);
      this.#write({ id: r.id, result: result ?? {} });
    } catch (err) {
      this.#write({ id: r.id, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } });
    }
  }

  /** SIGTERM to the process group, SIGKILL after `graceMs` */
  async kill(graceMs = 3000): Promise<void> {
    if (this.#exited) return;
    this.#signal('SIGTERM');
    const t = setTimeout(() => this.#signal('SIGKILL'), graceMs);
    t.unref?.();
    await this.exited;
    clearTimeout(t);
  }

  #signal(sig: NodeJS.Signals): void {
    const pid = this.#child.pid;
    if (!pid) return;
    try {
      if (process.platform !== 'win32') process.kill(-pid, sig);
      else this.#child.kill(sig);
    } catch {
      try {
        this.#child.kill(sig);
      } catch {
        /* already gone */
      }
    }
  }
}

/** strip tokens and e-mail addresses from text that may reach the UI */
export function redact(value: string): string {
  return value
    .replace(/(?:sk-|sess-|eyJ)[A-Za-z0-9._-]{12,}/g, '[ukryte]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [ukryte]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[e-mail]');
}

export { asRec };
