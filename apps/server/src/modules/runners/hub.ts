import type { WebSocket } from 'ws';
import {
  runnerClientMessageSchema,
  type AgentRunEvent,
  type Id,
  type Runner,
  type RunnerClientMessage,
  type RunnerExecution,
  type RunnerJob,
  type RunnerServerMessage,
  type RunnerSink,
} from '@hive/contracts';
import type { Logger } from '../../sdk.ts';

/** close codes of /ws/runner */
export const RUNNER_CLOSE = { unauthorized: 4401, replaced: 4409, revoked: 4403, shutdown: 1001 } as const;

const HEARTBEAT_MS = 30_000;

interface Connection {
  deviceId: Id;
  socket: WebSocket;
  alive: boolean;
}

interface ActiveExecution {
  deviceId: Id;
  sink: RunnerSink;
}

/**
 * Live /ws/runner connections (one per device; a new connection replaces the old one) and the
 * `Runner` implementation for devices. Runs dispatched to a device are tracked by run id; only
 * the device a run was sent to may report its events.
 */
export class RunnerHub {
  readonly #connections = new Map<Id, Connection>();
  readonly #runs = new Map<Id, ActiveExecution>();
  readonly #log: Logger;
  readonly #onStatus: (deviceId: Id, online: boolean) => void;
  #heartbeat: NodeJS.Timeout | null = null;

  constructor(opts: { log: Logger; onStatus: (deviceId: Id, online: boolean) => void }) {
    this.#log = opts.log;
    this.#onStatus = opts.onStatus;
    this.#heartbeat = setInterval(() => {
      for (const conn of this.#connections.values()) {
        if (!conn.alive) {
          conn.socket.terminate();
          continue;
        }
        conn.alive = false;
        try {
          conn.socket.ping();
        } catch {
          /* closing */
        }
      }
    }, HEARTBEAT_MS);
    this.#heartbeat.unref();
  }

  isOnline(deviceId: Id): boolean {
    return this.#connections.has(deviceId);
  }

  onlineIds(): Id[] {
    return [...this.#connections.keys()];
  }

  /** Attach an authenticated socket of a device. */
  attach(deviceId: Id, socket: WebSocket, onHello: (msg: Extract<RunnerClientMessage, { t: 'hello' }>) => void): void {
    const previous = this.#connections.get(deviceId);
    if (previous) previous.socket.close(RUNNER_CLOSE.replaced, 'replaced by a new connection');
    const conn: Connection = { deviceId, socket, alive: true };
    this.#connections.set(deviceId, conn);
    socket.on('pong', () => (conn.alive = true));
    socket.on('message', (raw) => {
      conn.alive = true;
      this.#onMessage(conn, raw.toString(), onHello);
    });
    socket.on('close', () => this.#onClose(conn));
    socket.on('error', (err) => this.#log.debug({ err, deviceId }, 'runner socket error'));
    // v1 only until the hub implements protocol v2 (seq/ack, resume, approvals — docs/HIVE-CORE.md §8);
    // then announce RUNNER_PROTOCOL_VERSION and negotiate with the runner's hello
    this.#send(conn, { t: 'hello', deviceId, protocol: 1 });
    if (!previous) this.#onStatus(deviceId, true);
  }

  /** Close the device's connection (revoked). */
  disconnect(deviceId: Id, code: number = RUNNER_CLOSE.revoked, reason = 'revoked'): void {
    this.#connections.get(deviceId)?.socket.close(code, reason);
  }

  #onMessage(conn: Connection, raw: string, onHello: (msg: Extract<RunnerClientMessage, { t: 'hello' }>) => void): void {
    let msg: RunnerClientMessage;
    try {
      msg = runnerClientMessageSchema.parse(JSON.parse(raw));
    } catch {
      this.#send(conn, { t: 'error', code: 'bad_message', message: 'Niepoprawna wiadomość runnera' });
      return;
    }
    switch (msg.t) {
      case 'hello':
        onHello(msg);
        return;
      case 'ping':
        this.#send(conn, { t: 'pong', ...(msg.id ? { id: msg.id } : {}) });
        return;
      case 'run.accepted':
        return;
      case 'run.event': {
        const exec = this.#runs.get(msg.runId);
        if (!exec || exec.deviceId !== conn.deviceId) return;
        const event = msg.event as unknown as AgentRunEvent;
        if (event.type === 'done') return; // the run ends with run.done
        exec.sink.event(event);
        return;
      }
      case 'run.done': {
        const exec = this.#runs.get(msg.runId);
        if (!exec || exec.deviceId !== conn.deviceId) return;
        this.#runs.delete(msg.runId);
        exec.sink.done({ status: msg.status, result: msg.result, error: msg.error, providerSessionId: msg.providerSessionId ?? null });
        return;
      }
    }
  }

  #onClose(conn: Connection): void {
    if (this.#connections.get(conn.deviceId) !== conn) return; // replaced
    this.#connections.delete(conn.deviceId);
    for (const [runId, exec] of this.#runs) {
      if (exec.deviceId !== conn.deviceId) continue;
      this.#runs.delete(runId);
      exec.sink.done({ status: 'failed', result: null, error: 'Urządzenie rozłączyło się w trakcie przebiegu — uruchom ponownie albo przenieś na serwer.' });
    }
    this.#onStatus(conn.deviceId, false);
  }

  #send(conn: Connection, message: RunnerServerMessage): boolean {
    if (conn.socket.readyState !== conn.socket.OPEN) return false;
    conn.socket.send(JSON.stringify(message));
    return true;
  }

  /** `Runner` for one device. */
  runnerFor(deviceId: Id): Runner {
    return {
      id: `device:${deviceId}`,
      kind: 'device',
      isAvailable: () => this.isOnline(deviceId),
      start: async (job: RunnerJob, sink: RunnerSink): Promise<RunnerExecution> => {
        const conn = this.#connections.get(deviceId);
        if (!conn) throw new Error('Urządzenie jest offline');
        this.#runs.set(job.runId, { deviceId, sink });
        if (!this.#send(conn, { t: 'run.start', job })) {
          this.#runs.delete(job.runId);
          throw new Error('Nie udało się wysłać zlecenia do urządzenia');
        }
        return {
          steer: async (text) => {
            const c = this.#connections.get(deviceId);
            if (!c || !this.#send(c, { t: 'run.steer', runId: job.runId, text })) throw new Error('Urządzenie jest offline');
          },
          interrupt: async (reason) => {
            const c = this.#connections.get(deviceId);
            if (c) this.#send(c, { t: 'run.interrupt', runId: job.runId, ...(reason ? { reason } : {}) });
          },
        };
      },
    };
  }

  close(): void {
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    for (const conn of this.#connections.values()) conn.socket.close(RUNNER_CLOSE.shutdown, 'server shutdown');
    this.#connections.clear();
  }
}
