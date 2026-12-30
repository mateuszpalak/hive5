import { randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { createWebSocketStream, type WebSocket } from 'ws';
import type { DevicePreviewEndReason, Id, RunnerClientMessage, RunnerServerMessage } from '@hive/contracts';

const OPEN_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 15_000;
const BUFFERED_BYTES = 256 * 1024;

type DeviceMessage = Extract<RunnerClientMessage, { t: 'preview.opened' | 'preview.closed' | 'preview.refused' }>;
export type TunnelOpening = { ok: true; appPort: number } | { ok: false; reason: DevicePreviewEndReason | 'offline' };

interface Tunnel {
  deviceId: Id;
  streams: Set<Duplex>;
  opened: ((opening: TunnelOpening) => void) | null;
}

interface Dialing {
  previewId: Id;
  settle: (stream: Duplex | null) => void;
}

export class PreviewTunnels {
  readonly #send: (deviceId: Id, message: RunnerServerMessage) => boolean;
  readonly #tunnels = new Map<Id, Tunnel>();
  readonly #dialing = new Map<Id, Dialing>();
  onEnded: (previewId: Id, reason: DevicePreviewEndReason | 'offline') => void = () => {};

  constructor(send: (deviceId: Id, message: RunnerServerMessage) => boolean) {
    this.#send = send;
  }

  open(deviceId: Id, previewId: Id, runId: Id, expiresInMs: number): Promise<TunnelOpening> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.close(previewId);
        settle({ ok: false, reason: 'offline' });
      }, OPEN_TIMEOUT_MS);
      timer.unref();
      const tunnel: Tunnel = { deviceId, streams: new Set(), opened: null };
      const settle = (opening: TunnelOpening) => {
        clearTimeout(timer);
        tunnel.opened = null;
        if (!opening.ok) this.#forget(previewId);
        resolve(opening);
      };
      tunnel.opened = settle;
      this.#tunnels.set(previewId, tunnel);
      if (!this.#send(deviceId, { t: 'preview.open', previewId, runId, expiresInMs })) settle({ ok: false, reason: 'offline' });
    });
  }

  connect(previewId: Id): Promise<Duplex> {
    const tunnel = this.#tunnels.get(previewId);
    if (!tunnel) return Promise.reject(new Error('The preview is closed'));
    const connectionId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => settle(null), CONNECT_TIMEOUT_MS);
      timer.unref();
      const settle = (stream: Duplex | null) => {
        clearTimeout(timer);
        this.#dialing.delete(connectionId);
        if (stream) resolve(stream);
        else reject(new Error('The device did not connect to the application'));
      };
      this.#dialing.set(connectionId, { previewId, settle });
      if (!this.#send(tunnel.deviceId, { t: 'preview.connect', previewId, connectionId })) settle(null);
    });
  }

  accept(deviceId: Id, connectionId: string, socket: WebSocket): boolean {
    const dialing = this.#dialing.get(connectionId);
    const tunnel = dialing && this.#tunnels.get(dialing.previewId);
    if (!dialing || tunnel?.deviceId !== deviceId) return false;
    const stream = createWebSocketStream(socket, { readableHighWaterMark: BUFFERED_BYTES, writableHighWaterMark: BUFFERED_BYTES });
    stream.on('error', () => stream.destroy());
    stream.once('close', () => {
      tunnel.streams.delete(stream);
      socket.terminate();
    });
    tunnel.streams.add(stream);
    dialing.settle(stream);
    return true;
  }

  onMessage(deviceId: Id, msg: DeviceMessage): void {
    const tunnel = this.#tunnels.get(msg.previewId);
    if (tunnel?.deviceId !== deviceId) return;
    if (msg.t === 'preview.opened') tunnel.opened?.({ ok: true, appPort: msg.appPort });
    else if (msg.t === 'preview.closed') this.#ended(msg.previewId, tunnel, msg.reason);
    else if (this.#dialing.get(msg.connectionId)?.previewId === msg.previewId) this.#dialing.get(msg.connectionId)?.settle(null);
  }

  close(previewId: Id): void {
    const tunnel = this.#tunnels.get(previewId);
    if (!tunnel) return;
    this.#send(tunnel.deviceId, { t: 'preview.close', previewId });
    this.#forget(previewId);
  }

  dropDevice(deviceId: Id): void {
    for (const [previewId, tunnel] of [...this.#tunnels]) if (tunnel.deviceId === deviceId) this.#ended(previewId, tunnel, 'offline');
  }

  #ended(previewId: Id, tunnel: Tunnel, reason: DevicePreviewEndReason | 'offline'): void {
    if (tunnel.opened) return tunnel.opened({ ok: false, reason });
    this.#forget(previewId);
    this.onEnded(previewId, reason);
  }

  #forget(previewId: Id): void {
    const tunnel = this.#tunnels.get(previewId);
    this.#tunnels.delete(previewId);
    for (const stream of tunnel?.streams ?? []) stream.destroy();
    for (const dialing of [...this.#dialing.values()]) if (dialing.previewId === previewId) dialing.settle(null);
  }
}
