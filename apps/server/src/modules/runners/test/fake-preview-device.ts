import { connect } from 'node:net';
import { pipeline } from 'node:stream';
import WebSocket, { createWebSocketStream } from 'ws';
import { RUNNER_FEATURES, type RunnerServerMessage } from '@hive/contracts';

type PreviewMessage = Extract<RunnerServerMessage, { t: `preview.${string}` }>;

export class FakePreviewDevice {
  readonly seen: PreviewMessage[] = [];
  appPort = 0;
  answersOpen = true;
  connectionToken: string | null = null;
  readonly #address: string;
  readonly #token: string;
  readonly #socket: WebSocket;

  constructor(address: string, token: string, onRunStart: (runId: string) => void) {
    this.#address = address;
    this.#token = token;
    this.#socket = new WebSocket(`${address}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.#socket.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as RunnerServerMessage;
      if (msg.t === 'run.start') onRunStart(msg.job.runId);
      if (!msg.t.startsWith('preview.')) return;
      this.seen.push(msg as PreviewMessage);
      this.#onPreview(msg as PreviewMessage);
    });
  }

  async online(features: readonly string[] = RUNNER_FEATURES): Promise<void> {
    await new Promise((resolve, reject) => {
      this.#socket.once('open', resolve);
      this.#socket.once('error', reject);
    });
    this.send({ t: 'hello', runnerVersion: '0.1.3', os: 'linux', protocol: 2, features });
  }

  send(message: object): void {
    this.#socket.send(JSON.stringify(message));
  }

  close(): void {
    this.#socket.close();
  }

  #onPreview(msg: PreviewMessage): void {
    if (msg.t === 'preview.open' && this.answersOpen) this.send({ t: 'preview.opened', previewId: msg.previewId, appPort: this.appPort });
    if (msg.t !== 'preview.connect') return;
    const headers = { authorization: `Bearer ${this.connectionToken ?? this.#token}`, 'x-hive5-preview-connection': msg.connectionId };
    const data = new WebSocket(`${this.#address}/ws/runner/preview`, { headers });
    data.on('error', () => data.terminate());
    data.once('open', () => {
      const [stream, app] = [createWebSocketStream(data), connect(this.appPort, '127.0.0.1')];
      pipeline(stream, app, stream, () => {
        stream.destroy();
        app.destroy();
        data.terminate();
      });
    });
  }
}
