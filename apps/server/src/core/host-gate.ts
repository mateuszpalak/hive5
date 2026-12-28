import { createServer, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

export interface HostClaim {
  owns(host: string): boolean;
  onRequest(req: IncomingMessage, res: ServerResponse): void;
  onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
}

export function hostName(host: string | undefined): string {
  return (host ?? '').toLowerCase().replace(/:\d*$/, '').replace(/\.$/, '');
}

export class HostGate {
  readonly upgrades: Server = createServer();
  readonly #claims: HostClaim[] = [];
  #listensForUpgrades = false;

  claim(claim: HostClaim): void {
    this.#claims.push(claim);
  }

  readonly createServer = (hive: RequestListener, options: Record<string, unknown>): Server => {
    const server = createServer((req, res) => {
      const claim = this.#claimOf(req);
      if (claim) claim.onRequest(req, res);
      else hive(req, res);
    });
    server.keepAliveTimeout = Number(options['keepAliveTimeout'] ?? 0);
    server.requestTimeout = Number(options['requestTimeout'] ?? 0);
    server.setTimeout(Number(options['connectionTimeout'] ?? 0));
    if (this.#listensForUpgrades) return server;
    this.#listensForUpgrades = true;
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const claim = this.#claimOf(req);
      if (claim) claim.onUpgrade(req, socket, head);
      else this.upgrades.emit('upgrade', req, socket, head);
    });
    return server;
  };

  #claimOf(req: IncomingMessage): HostClaim | undefined {
    const host = hostName(req.headers.host);
    return this.#claims.find((c) => c.owns(host));
  }
}
