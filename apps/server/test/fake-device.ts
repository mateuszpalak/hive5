import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  RUNNER_FEATURES,
  type AgentRunEvent,
  type Device,
  type DeviceReviewOp,
  type DeviceReviewRequest,
  type DeviceReviewResult,
  type Id,
  type Runner,
  type RunnerExecution,
  type RunnerFeature,
  type RunnerJudgeOutcome,
  type RunnerJob,
  type RunnerSink,
  type RunnersService,
  type RunRunnerDevice,
  type RunSnapshot,
} from '@hive/contracts';
import type { ProviderPlugin, ToolResult } from '@hive/plugin-sdk';
import { z } from 'zod';
import { HttpError } from '../src/sdk.ts';
import { fakeState } from './fake-provider.ts';
import type { TestApp } from './helpers.ts';

type RunSnapshotInfo = Omit<RunSnapshot, 't' | 'runId'>;

export interface PreparedWorkspace {
  cwd: string;
  snapshot?: RunSnapshotInfo;
}

export interface FakeDevicesOptions {
  autoDevice?: boolean;
  prepare?: (job: RunnerJob, deviceId: Id) => Promise<PreparedWorkspace | null>;
  reviewGit?: (request: DeviceReviewRequest) => Promise<unknown>;
  loginDir?: string;
  judge?: (request: Parameters<RunnersService['judge']>[0]) => Promise<RunnerJudgeOutcome>;
}

interface OwnedDevice extends RunRunnerDevice {
  orgId: Id;
  name: string;
}

interface McpToolInfo {
  name: string;
  description?: string;
  annotations?: { readOnlyHint?: boolean };
}

const NOT_LOGGED_IN = 'The Claude account is not logged in or the login has expired: connect it in Settings → AI accounts.';
const MCP_HEADERS = { accept: 'application/json, text/event-stream', 'content-type': 'application/json' };

function rpcResult<T>(contentType: string, body: string): T {
  const json = contentType.includes('text/event-stream')
    ? body
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .at(-1)
        ?.slice('data: '.length)
    : body;
  const message = JSON.parse(json ?? '') as { result?: T; error?: { message: string } };
  if (message.error || message.result === undefined) throw new Error(message.error?.message ?? 'The run MCP server sent no result');
  return message.result;
}

function toolResult(text: string, isError: boolean): ToolResult {
  const failed = isError ? { isError } : {};
  try {
    const content: unknown = JSON.parse(text);
    if (typeof content === 'object' && content !== null) return { content: content as Exclude<ToolResult['content'], string>, ...failed };
  } catch {
    return { content: text, ...failed };
  }
  return { content: text, ...failed };
}

export class FakeDevices {
  readonly jobs: RunnerJob[] = [];
  readonly steered: { runId: Id; text: string }[] = [];
  readonly preferred = new Map<Id, Id>();
  features: ReadonlySet<RunnerFeature> = new Set(RUNNER_FEATURES);
  autoDevice: boolean;
  readonly #app: TestApp;
  readonly #options: FakeDevicesOptions;
  readonly #devices: OwnedDevice[] = [];
  readonly #cwds: string[] = [];
  readonly #plugins = new Map<string, Promise<ProviderPlugin>>();

  constructor(app: TestApp, options: FakeDevicesOptions = {}) {
    this.#app = app;
    this.#options = options;
    this.autoDevice = options.autoDevice ?? true;
  }

  add(ownerId: Id, orgId: Id, over: Partial<RunRunnerDevice> = {}): RunRunnerDevice {
    const device: OwnedDevice = {
      id: randomUUID(),
      ownerId,
      orgId,
      name: `Device of ${ownerId.slice(0, 8)}`,
      online: true,
      myDevice: true,
      sandboxEnabled: true,
      sandboxKind: 'bwrap',
      networkRestriction: true,
      ...over,
    };
    this.#devices.push(device);
    return device;
  }

  deviceOf(ownerId: Id, orgId: Id): RunRunnerDevice {
    return this.#owned(ownerId, orgId)[0] ?? this.add(ownerId, orgId);
  }

  async setOnline(deviceId: Id, online: boolean): Promise<void> {
    const device = this.#devices.find((d) => d.id === deviceId)!;
    device.online = online;
    await this.#app.bus.emit('runner.device.changed', { device: this.#view(device) });
  }

  jobOf(runId: Id): RunnerJob | undefined {
    return this.jobs.find((job) => job.runId === runId);
  }

  async cleanup(): Promise<void> {
    await Promise.all(this.#cwds.map((cwd) => rm(cwd, { recursive: true, force: true })));
  }

  service(): RunnersService {
    return {
      resolveDevice: async (userId, orgId, target) => {
        const own = this.#visible(userId, orgId);
        const device = target === 'my-device' ? own[0] : own.find((d) => `device:${d.id}` === target);
        return device ? { deviceId: device.id, online: device.online } : null;
      },
      deviceRunner: (deviceId) => this.#runner(deviceId),
      preferredDeviceOf: async (userId) => this.preferred.get(userId) ?? null,
      supportsFeature: (_deviceId, feature) => this.features.has(feature),
      judge: async (request) => (await this.#options.judge?.(request)) ?? { ok: false, reason: 'no_device' },
      providerLogins: async (userId) => {
        const orgs = await this.#app.identity.listOrgs(userId);
        return orgs
          .flatMap((org) => this.#visible(userId, org.id))
          .map((d) => ({ deviceId: d.id, name: d.name, online: d.online, loggedIn: fakeState().connected, account: { email: 'ala@example.com' }, checkedAt: new Date().toISOString() }));
      },
      devicesOf: async (userId, orgId) => this.#visible(userId, orgId).map((d) => ({ id: d.id, name: d.name, online: d.online, myDevice: d.myDevice })),
      runRunnerDevices: async (userId, orgId) => this.#visible(userId, orgId).map(({ orgId: _org, name: _name, ...device }) => device),
      visibleDevices: async (userId, orgId) => this.#visible(userId, orgId).map((d) => ({ id: d.id, name: d.name, online: d.online, ownerId: d.ownerId })),
      reviewGit: <T extends DeviceReviewOp>(_deviceId: Id, request: T & { cwd: string }) => {
        const answer = this.#options.reviewGit;
        if (!answer) throw new Error('This test device keeps no repository');
        return answer(request) as Promise<DeviceReviewResult<T['op']>>;
      },
      releaseRun: () => false,
      freeSlots: () => null,
      runEnvironment: async () => null,
      offersBrowser: async () => false,
      checkInBrowser: async () => ({ ok: false, reason: 'not_enabled', detail: 'No environment in this test' }),
      commandCheckDevice: async () => null,
      runCommandChecks: async () => ({ ok: false, reason: 'unknown_name', detail: 'No environment in this test', output: null }),
      environmentTrial: async () => ({ configured: false, outcome: null }),
    };
  }

  #owned(ownerId: Id, orgId: Id): OwnedDevice[] {
    return this.#devices.filter((d) => d.ownerId === ownerId && d.orgId === orgId);
  }

  #visible(userId: Id, orgId: Id): OwnedDevice[] {
    if (this.autoDevice && this.#owned(userId, orgId).length === 0) this.add(userId, orgId);
    return this.#owned(userId, orgId);
  }

  #view(d: OwnedDevice): Device {
    const now = new Date().toISOString();
    return { id: d.id, orgId: d.orgId, ownerId: d.ownerId, name: d.name, os: 'linux', online: d.online, sharedWith: [], createdAt: now, lastSeenAt: now, revokedAt: null };
  }

  #runner(deviceId: Id): Runner | null {
    const device = this.#devices.find((d) => d.id === deviceId);
    if (!device) return null;
    return { id: `device:${deviceId}`, kind: 'device', isAvailable: () => device.online, start: (job, sink) => this.#start(job, sink, deviceId) };
  }

  #plugin(provider: string): Promise<ProviderPlugin> {
    const loaded = this.#plugins.get(provider) ?? this.#app.plugins.getProvider(provider);
    this.#plugins.set(provider, loaded);
    return loaded;
  }

  async #start(job: RunnerJob, sink: RunnerSink, deviceId: Id): Promise<RunnerExecution> {
    this.jobs.push(job);
    const abort = new AbortController();
    let interrupt = async (): Promise<void> => {};
    void this.#work(job, sink, deviceId, abort, (fn) => (interrupt = fn));
    return {
      steer: async (text) => {
        if (!this.features.has('steer')) throw new HttpError(409, 'not_steerable', 'This test device takes no steering');
        this.steered.push({ runId: job.runId, text });
      },
      interrupt: async () => {
        abort.abort();
        await interrupt();
      },
    };
  }

  async #work(job: RunnerJob, sink: RunnerSink, deviceId: Id, abort: AbortController, onInterrupt: (fn: () => Promise<void>) => void): Promise<void> {
    let done: Extract<AgentRunEvent, { type: 'done' }> | null = null;
    let lastError: string | null = null;
    let sessionId: string | null = null;
    try {
      if (!fakeState().connected) throw new Error(NOT_LOGGED_IN);
      const workspace = await this.#workspace(job, deviceId);
      sink.isolation?.({ sandbox: 'bwrap' });
      if (workspace.snapshot) {
        sink.snapshot?.(workspace.snapshot);
        await this.#snapshotStored(job.runId);
      }
      const plugin = await this.#plugin(job.provider);
      const session = await plugin.createSession(this.#userContext(job, abort.signal), await this.#sessionOptions(job, sink, workspace.cwd));
      onInterrupt(() => session.interrupt());
      for await (const event of session.run(job.prompt, { signal: abort.signal })) {
        if (event.type === 'done') done = event;
        else {
          if (event.type === 'error') lastError = event.message;
          sink.event(event);
        }
      }
      sessionId = session.id;
      await session.close();
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (!abort.signal.aborted) sink.event({ type: 'error', message: lastError });
    }
    const status = abort.signal.aborted ? 'cancelled' : (done?.status ?? (lastError ? 'failed' : 'succeeded'));
    sink.done({ status, result: done?.result ?? null, error: status === 'failed' ? (lastError ?? 'Starting the agent failed') : null, providerSessionId: sessionId });
  }

  #userContext(job: RunnerJob, signal: AbortSignal): Parameters<ProviderPlugin['createSession']>[0] {
    return { userId: job.actingUserId, configDir: this.#options.loginDir ?? join(tmpdir(), 'hive-fake-device-login'), signal } as Parameters<ProviderPlugin['createSession']>[0];
  }

  async #workspace(job: RunnerJob, deviceId: Id): Promise<PreparedWorkspace> {
    const prepared = await this.#options.prepare?.(job, deviceId);
    if (prepared) return prepared;
    const cwd = await mkdtemp(join(tmpdir(), 'hive-fake-device-'));
    this.#cwds.push(cwd);
    return { cwd };
  }

  async #snapshotStored(runId: Id): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt++) {
      const [row] = await this.#app.db<{ startCommit: string | null }[]>`SELECT start_commit FROM agent_runs WHERE id = ${runId}`;
      if (row?.startCommit) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('The server did not record the snapshot of the run');
  }

  async #sessionOptions(job: RunnerJob, sink: RunnerSink, cwd: string): Promise<Parameters<ProviderPlugin['createSession']>[1]> {
    const approve = async (tool: string, input: unknown, title: string) => sink.approval!({ requestId: randomUUID(), tool, input, title });
    return {
      cwd,
      ...(job.model ? { model: job.model } : {}),
      systemPrompt: job.systemPrompt,
      tools: await this.#tools(job),
      toolContext: { orgId: job.orgId, actingUserId: job.actingUserId, agentId: job.agentId, runId: job.runId, ...(job.projectId ? { projectId: job.projectId } : {}) },
      permissionMode: job.permissionMode,
      requestApproval: async (r) => (await approve(r.tool, r.input, r.title)).decision === 'allow',
      submitPlan: async (plan) => (await approve('ExitPlanMode', { plan }, 'ExitPlanMode')).message ?? '',
      ...(job.resumeSessionId ? { resumeSessionId: job.resumeSessionId } : {}),
      ...(job.maxTurns ? { maxTurns: job.maxTurns } : {}),
      ...(job.guards ? { guards: job.guards } : {}),
    };
  }

  async #tools(job: RunnerJob): Promise<Parameters<ProviderPlugin['createSession']>[1]['tools']> {
    if (!job.mcp) return [];
    const { tools } = await this.#mcp<{ tools: McpToolInfo[] }>(job, 'tools/list', {});
    return tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? '',
      readOnly: tool.annotations?.readOnlyHint === true,
      inputSchema: z.any(),
      handler: async (input: unknown) => {
        const out = await this.#mcp<{ content: { text: string }[]; isError?: boolean }>(job, 'tools/call', { name: tool.name, arguments: input });
        return toolResult(out.content.map((c) => c.text).join('\n'), out.isError === true);
      },
    }));
  }

  async #mcp<T>(job: RunnerJob, method: string, params: Record<string, unknown>): Promise<T> {
    const res = await this.#app.app.inject({
      method: 'POST',
      url: '/mcp/run',
      headers: { ...MCP_HEADERS, authorization: `Bearer ${job.mcp!.token}` },
      payload: { jsonrpc: '2.0', id: 1, method, params },
    });
    return rpcResult<T>(String(res.headers['content-type'] ?? ''), res.body);
  }
}

export function installFakeDevices(app: TestApp, options: FakeDevicesOptions = {}): FakeDevices {
  const devices = new FakeDevices(app, options);
  app.services.provide('runners', devices.service());
  return devices;
}
