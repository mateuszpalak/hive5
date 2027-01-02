import { randomUUID } from 'node:crypto';
import type { BrowserCheckOutcome, BrowserCheckRequest, CommandCheckOutcome, CommandCheckRequest, Id, RunnerClientMessage, RunnerServerMessage } from '@hive/contracts';
import { BrowserAsks } from './browser-asks.ts';
import { CommandAsks } from './command-checks.ts';

export class DeviceAsks {
  readonly #browser = new BrowserAsks();
  readonly #commands = new CommandAsks();
  readonly #send: (deviceId: Id, message: RunnerServerMessage) => boolean;

  constructor(send: (deviceId: Id, message: RunnerServerMessage) => boolean) {
    this.#send = send;
  }

  checkInBrowser(deviceId: Id, runId: Id, request: BrowserCheckRequest): Promise<BrowserCheckOutcome> {
    return this.#browser.ask(deviceId, request, (requestId) => this.#send(deviceId, { t: 'browser.check', requestId, runId, ...request }));
  }

  checkCommands(deviceId: Id, request: CommandCheckRequest): Promise<CommandCheckOutcome> {
    const requestId = `cmd_${randomUUID()}`;
    return this.#commands.ask(deviceId, requestId, () => this.#send(deviceId, { t: 'command.check', requestId, ...request }));
  }

  onMessage(deviceId: Id, msg: Extract<RunnerClientMessage, { t: 'browser.screenshot' | 'browser.recording' | 'browser.result' | 'command.result' }>): void {
    if (msg.t === 'command.result') this.#commands.onMessage(deviceId, msg);
    else this.#browser.onMessage(deviceId, msg);
  }

  dropDevice(deviceId: Id | null, detail: string): void {
    this.#browser.dropDevice(deviceId, detail);
    this.#commands.dropDevice(deviceId);
  }
}
