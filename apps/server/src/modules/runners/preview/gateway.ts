import { request, type ClientRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { pipeline, Transform, type Duplex } from 'node:stream';
import { PREVIEW_LIMITS, sm, type ServerMessage } from '@hive/contracts';
import { hostName, type HostClaim, type Logger } from '../../../sdk.ts';
import type { PreviewAddress } from './address.ts';
import { ENTER_PATH, enterPage, localeOfBrowser, messagePage, OWN_PAGE_HEADERS } from './enter-page.ts';
import { accessCookieName, cookieValues, requestHeadersForApp, responseHeadersForBrowser } from './headers.ts';
import type { Grant, OpenPreview, Previews } from './previews.ts';

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const RESERVED_PREFIX = '/.hive5/';
const TICKET_BYTES = 200;
const ANSWER_TIMEOUT_MS = 60_000;
const BURST_REQUESTS = 2000;
const REQUESTS_PER_SECOND = 100;
const REFUSALS_PER_MINUTE = 60;
const WEBSOCKET_ANSWER_HEADERS = ['sec-websocket-accept', 'sec-websocket-protocol', 'sec-websocket-extensions'];

interface Refusal {
  status: number;
  message: ServerMessage;
}

const NOT_FOUND: Refusal = { status: 404, message: sm('previewPageClosed') };
const NO_ACCESS: Refusal = { status: 401, message: sm('previewPageNoAccess') };
const NOT_ALLOWED: Refusal = { status: 403, message: sm('previewPageRefused') };
const TOO_MANY: Refusal = { status: 429, message: sm('previewPageBusy') };
const TOO_LARGE: Refusal = { status: 413, message: sm('previewPageRefused') };
const NO_ANSWER: Refusal = { status: 502, message: sm('previewPageNoAnswer') };

type Admission = { preview: OpenPreview; grant: Grant } | { refusal: Refusal };

function atMost(bytes: number): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      if (seen > bytes) done(new Error('The preview limit was reached'));
      else done(null, chunk);
    },
  });
}

function takeRequest(grant: Grant): boolean {
  const now = Date.now();
  grant.tokens = Math.min(BURST_REQUESTS, grant.refilledAt ? grant.tokens + ((now - grant.refilledAt) / 1000) * REQUESTS_PER_SECOND : BURST_REQUESTS);
  grant.refilledAt = now;
  if (grant.tokens < 1) return false;
  grant.tokens -= 1;
  return true;
}

function countRefusal({ refused }: OpenPreview): boolean {
  const now = Date.now();
  if (now - refused.since > 60_000) Object.assign(refused, { count: 0, since: now });
  refused.count += 1;
  return refused.count <= REFUSALS_PER_MINUTE;
}

const isServiceWorkerScript = (req: IncomingMessage) => req.headers['service-worker'] !== undefined || req.headers['sec-fetch-dest'] === 'serviceworker';

export class PreviewGateway implements HostClaim {
  readonly #previews: Previews;
  readonly #address: PreviewAddress;
  readonly #log: Logger;
  readonly #cookie: string;

  constructor(previews: Previews, address: PreviewAddress, log: Logger) {
    this.#previews = previews;
    this.#address = address;
    this.#log = log;
    this.#cookie = accessCookieName(address.secure);
  }

  owns(host: string): boolean {
    return this.#address.owns(host);
  }

  onRequest(req: IncomingMessage, res: ServerResponse): void {
    res.on('error', () => res.destroy());
    const preview = this.#previewOf(req);
    if (!preview) return this.#refuse(req, res, NOT_FOUND);
    const path = (req.url ?? '').split('?', 1)[0]!;
    if (path.startsWith(RESERVED_PREFIX)) return this.#onReservedPath(req, res, preview, path);
    const admission = this.#admit(req, preview);
    if ('refusal' in admission) return this.#refuse(req, res, admission.refusal);
    this.#forward(req, res, admission.preview, admission.grant);
  }

  onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    const preview = this.#previewOf(req);
    const admission = preview ? this.#admit(req, preview) : { refusal: NOT_FOUND };
    const fromOwnPage = preview && req.headers.origin === this.#address.originOf(preview.label);
    const isWebSocket = req.method === 'GET' && req.headers.upgrade?.toLowerCase() === 'websocket';
    if ('refusal' in admission) return refuseUpgrade(socket, admission.refusal.status);
    if (!fromOwnPage || !isWebSocket) return refuseUpgrade(socket, 403);
    const { grant } = admission;
    const open = [...admission.preview.grants.values()].reduce((sum, g) => sum + g.webSockets, 0);
    if (open >= PREVIEW_LIMITS.webSockets) return refuseUpgrade(socket, 503);
    grant.webSockets += 1;
    this.#track(grant, socket, () => (grant.webSockets -= 1));
    this.#forwardUpgrade(req, socket, head, admission.preview);
  }

  #previewOf(req: IncomingMessage): OpenPreview | null {
    const label = this.#address.labelOf(hostName(req.headers.host));
    return label ? this.#previews.byLabel(label) : null;
  }

  #admit(req: IncomingMessage, preview: OpenPreview): Admission {
    const origin = this.#address.originOf(preview.label);
    const site = req.headers['sec-fetch-site'];
    const grant = this.#previews.grantOf(preview, cookieValues(req.headers.cookie, this.#cookie));
    if (!grant) return { refusal: countRefusal(preview) ? NO_ACCESS : TOO_MANY };
    if (!takeRequest(grant)) return { refusal: TOO_MANY };
    if (!METHODS.has(req.method ?? '') || !req.url?.startsWith('/')) return { refusal: NOT_ALLOWED };
    if ((site !== undefined && site !== 'same-origin' && site !== 'none') || (req.headers.origin !== undefined && req.headers.origin !== origin)) return { refusal: NOT_ALLOWED };
    if (isServiceWorkerScript(req)) return { refusal: NOT_ALLOWED };
    return { preview, grant };
  }

  #onReservedPath(req: IncomingMessage, res: ServerResponse, preview: OpenPreview, path: string): void {
    if (path !== ENTER_PATH || (req.method !== 'GET' && req.method !== 'POST')) return this.#refuse(req, res, NOT_FOUND);
    if (req.method === 'GET') {
      res.writeHead(200, OWN_PAGE_HEADERS);
      res.end(enterPage(localeOfBrowser(req.headers['accept-language'])));
      return;
    }
    if (req.headers.origin !== this.#address.originOf(preview.label)) return this.#refuse(req, res, NOT_ALLOWED);
    if (!countRefusal(preview)) return this.#refuse(req, res, TOO_MANY);
    this.#enter(req, res, preview).catch((err: unknown) => {
      this.#log.warn({ err, runId: preview.runId }, 'opening a preview failed');
      this.#refuse(req, res, NO_ANSWER);
    });
  }

  async #enter(req: IncomingMessage, res: ServerResponse, preview: OpenPreview): Promise<void> {
    let ticket = '';
    for await (const chunk of req) {
      ticket += String(chunk);
      if (ticket.length > TICKET_BYTES) return this.#refuse(req, res, TOO_LARGE);
    }
    const token = await this.#previews.redeem(preview, ticket);
    if (!token) return this.#refuse(req, res, NO_ACCESS);
    preview.refused.count = 0;
    const cookie = `${this.#cookie}=${token}; Path=/; HttpOnly; SameSite=Strict${this.#address.secure ? '; Secure' : ''}`;
    res.writeHead(204, { ...OWN_PAGE_HEADERS, 'set-cookie': cookie });
    res.end();
  }

  #refuse(req: IncomingMessage, res: ServerResponse, { status, message }: Refusal): void {
    if (res.headersSent) return void res.destroy();
    res.writeHead(status, { ...OWN_PAGE_HEADERS, connection: 'close' });
    res.end(req.method === 'HEAD' ? undefined : messagePage(localeOfBrowser(req.headers['accept-language']), message));
  }

  #track(grant: Grant, socket: Duplex, ended: () => void): void {
    grant.sockets.add(socket);
    socket.once('close', () => {
      grant.sockets.delete(socket);
      ended();
    });
  }

  #forward(req: IncomingMessage, res: ServerResponse, preview: OpenPreview, grant: Grant): void {
    if (Number(req.headers['content-length'] ?? 0) > PREVIEW_LIMITS.requestBytes) return this.#refuse(req, res, TOO_LARGE);
    const inProgress = [...preview.grants.values()].reduce((sum, g) => sum + g.requests, 0);
    if (inProgress >= PREVIEW_LIMITS.requestsAtOnce) return this.#refuse(req, res, TOO_MANY);
    const { socket } = req;
    grant.requests += 1;
    grant.sockets.add(socket);
    const headers = requestHeadersForApp(req.headers, preview.appPort);
    if (req.headers['transfer-encoding'] !== undefined) headers['transfer-encoding'] = 'chunked';
    const upstream = request({ agent: preview.agent, method: req.method, path: req.url, headers, setHost: false });
    const slow = setTimeout(() => upstream.destroy(new Error('The application did not answer')), ANSWER_TIMEOUT_MS);
    res.once('close', () => {
      clearTimeout(slow);
      grant.requests -= 1;
      grant.sockets.delete(socket);
      if (!res.writableFinished) upstream.destroy();
    });
    upstream.on('error', () => this.#refuse(req, res, NO_ANSWER));
    upstream.on('response', (answer) => {
      clearTimeout(slow);
      this.#answer(res, answer, preview, upstream);
    });
    pipeline(req, atMost(PREVIEW_LIMITS.requestBytes), upstream, () => {});
  }

  #answer(res: ServerResponse, answer: IncomingMessage, preview: OpenPreview, upstream: ClientRequest): void {
    try {
      res.writeHead(answer.statusCode ?? 502, responseHeadersForBrowser(answer.headers, preview.appPort));
    } catch {
      upstream.destroy(new Error('The application sent an answer that cannot be passed on'));
      return;
    }
    pipeline(answer, atMost(PREVIEW_LIMITS.responseBytes), res, () => {});
  }

  #forwardUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, preview: OpenPreview): void {
    const upstream = request({
      method: 'GET',
      path: req.url,
      setHost: false,
      headers: { ...requestHeadersForApp(req.headers, preview.appPort), connection: 'Upgrade', upgrade: 'websocket' },
      createConnection: (_options, done) => {
        this.#previews.connect(preview).then(
          (stream) => done(null, stream),
          (err: Error) => {
            refuseUpgrade(socket, 502);
            upstream.destroy(err);
          },
        );
        return undefined;
      },
    });
    const slow = setTimeout(() => upstream.destroy(new Error('The application did not answer')), ANSWER_TIMEOUT_MS);
    socket.once('close', () => {
      clearTimeout(slow);
      upstream.destroy();
    });
    upstream.on('error', () => refuseUpgrade(socket, 502));
    upstream.on('response', () => {
      refuseUpgrade(socket, 502);
      upstream.destroy();
    });
    upstream.on('upgrade', (answer, stream, first) => {
      clearTimeout(slow);
      if (socket.destroyed) return void stream.destroy();
      const lines = WEBSOCKET_ANSWER_HEADERS.flatMap((name) => (answer.headers[name] === undefined ? [] : [`${name}: ${String(answer.headers[name])}`]));
      socket.write(['HTTP/1.1 101 Switching Protocols', 'connection: Upgrade', 'upgrade: websocket', ...lines, '', ''].join('\r\n'), 'latin1');
      if (first.length) socket.write(first);
      if (head.length) stream.write(head);
      pipeline(socket, stream, socket, () => {
        socket.destroy();
        stream.destroy();
      });
    });
    upstream.end();
  }
}

function refuseUpgrade(socket: Duplex, status: number): void {
  if (socket.writable) socket.end(`HTTP/1.1 ${status} Refused\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
}
