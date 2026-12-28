import { Agent, type ClientRequest, type ClientRequestArgs } from 'node:http';
import type { Duplex } from 'node:stream';

const IDLE_MS = 4000;
const IDLE_CONNECTIONS = 8;

export class TunnelAgent extends Agent {
  readonly #connect: () => Promise<Duplex>;
  readonly #idle = new WeakMap<Duplex, NodeJS.Timeout>();

  constructor(connect: () => Promise<Duplex>, connections: number) {
    super({ keepAlive: true, maxSockets: connections, maxTotalSockets: connections, maxFreeSockets: IDLE_CONNECTIONS });
    this.#connect = connect;
  }

  override createConnection(_options: ClientRequestArgs, done?: (err: Error | null, stream: Duplex) => void): undefined {
    this.#connect().then(
      (stream) => done?.(null, stream),
      (err: Error) => (done as ((err: Error) => void) | undefined)?.(err),
    );
  }

  override keepSocketAlive(stream: Duplex): boolean {
    const timer = setTimeout(() => stream.destroy(), IDLE_MS);
    timer.unref();
    this.#idle.set(stream, timer);
    return !stream.destroyed;
  }

  override reuseSocket(stream: Duplex, request: ClientRequest): void {
    clearTimeout(this.#idle.get(stream));
    request.reusedSocket = true;
  }
}
