import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  deviceReviewResultSchemas,
  reviewDiffResponseSchema,
  reviewResponseSchema,
  type AgentDetails,
  type AgentRunDetails,
  type AuthTokenResponse,
  type DeviceReviewRequest,
  type RegisterDeviceResponse,
  type ResultDiff,
  type ResultReview,
  type RunnerServerMessage,
  type RunWorktree,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { answerReviewRequest, deviceMirror, snapshotBeforeTurn, testGit } from './device-git.ts';

let t: TestApp;
let base: string;
let owner: AuthTokenResponse;
let pluginsDir: string;
let root: string;
let repo: string;
let remote: string;
let projectId: string;
let plainProjectId: string;

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 8000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const daemon = { ignoresParent: false };

class Device {
  readonly messages: RunnerServerMessage[] = [];
  readonly asked: DeviceReviewRequest[] = [];
  evil = false;
  failOp: string | null = null;
  ws!: WebSocket;
  async connect(token: string, features: string[] = ['seq', 'resume', 'approvals', 'steer', 'repo_paths', 'result_snapshots', 'review_parent']): Promise<void> {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as RunnerServerMessage;
      this.messages.push(msg);
      if (msg.t === 'review.git') void this.#review(msg);
    });
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.send({ t: 'hello', runnerVersion: '0.2.0', os: 'linux', protocol: 2, features });
    await this.next('hello');
  }
  async #review(msg: Extract<RunnerServerMessage, { t: 'review.git' }>): Promise<void> {
    const { t: _t, requestId, ...req } = msg;
    this.asked.push(req as DeviceReviewRequest);
    if (this.failOp === req.op) return this.send({ t: 'review.git.result', requestId, error: 'fatal: /home/someone/secret-repo/.git: permission denied' });
    if (this.evil) return this.send({ t: 'review.git.result', requestId, result: { files: [{ path: '', change: 'exploded' }], head: 'HEAD', tree: '../../etc', sha: 'x', patches: 'no' } });
    try {
      this.send({ t: 'review.git.result', requestId, result: await answerReviewRequest(req as DeviceReviewRequest, daemon) });
    } catch (err) {
      this.send({ t: 'review.git.result', requestId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }
  async next<T extends RunnerServerMessage['t']>(type: T, pred: (m: Extract<RunnerServerMessage, { t: T }>) => boolean = () => true): Promise<Extract<RunnerServerMessage, { t: T }>> {
    return waitFor(() => this.messages.find((m) => m.t === type && pred(m as Extract<RunnerServerMessage, { t: T }>)) as Extract<RunnerServerMessage, { t: T }> | undefined);
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'hive-device-review-'));
  repo = join(root, 'shop');
  remote = join(root, 'remote.git');
  await mkdir(join(repo, 'src'), { recursive: true });
  testGit(['init', '-q', '--bare', '-b', 'main', remote], root);
  testGit(['init', '-q', '-b', 'main'], repo);
  await writeFile(join(repo, 'src', 'pay.ts'), 'export const a = 1;\nexport const b = 2;\n');
  await writeFile(join(repo, 'README.md'), 'hello\n');
  testGit(['add', '.'], repo);
  testGit(['commit', '-q', '--no-gpg-sign', '-m', 'init'], repo);
  testGit(['remote', 'add', 'origin', remote], repo);
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ola@example.com', 'Ola Owner');
  fakeState().connected = true;
  const project = await api<{ project: { id: string } }>('POST', '/api/projects', owner.token, { name: 'Shop', settings: { defaultBranch: 'main', githubRepo: 'acme/shop' } });
  projectId = project.body.project.id;
  const plain = await api<{ project: { id: string } }>('POST', '/api/projects', owner.token, { name: 'Notes', settings: { defaultBranch: 'main' } });
  plainProjectId = plain.body.project.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});

async function deviceAgent(): Promise<{ device: RegisterDeviceResponse; agent: AgentDetails }> {
  const device = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', owner.token, { name: `Laptop ${Math.random().toString(36).slice(2, 6)}`, os: 'linux' })).body;
  const agent = (
    await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: `Coder ${crypto.randomUUID().slice(0, 4)}`, runnerTarget: `device:${device.device.id}`, permissions: 'full' })
  ).body.agent;
  return { device, agent };
}

async function deviceRun(dev: Device, agent: AgentDetails, edit: () => Promise<void>, opts: { snapshot?: 'taken' | 'unsupported'; project?: string; branch?: string } = {}): Promise<string> {
  const project = opts.project ?? projectId;
  const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Fix the payment', projectId: project })).body.run.id;
  const start = await dev.next('run.start', (m) => m.job.runId === runId);
  expect(start.job).toMatchObject({ workspace: 'task_worktree', projectId: project });
  dev.send({ t: 'run.accepted', runId, sandbox: 'bwrap' });
  if (opts.snapshot === 'unsupported') dev.send({ t: 'run.snapshot', runId, cwd: repo, commit: 'a'.repeat(40), head: 'a'.repeat(40) });
  else {
    const { commit, head } = await snapshotBeforeTurn(repo, runId);
    dev.send({ t: 'run.snapshot', runId, cwd: repo, commit, head, branch: opts.branch ?? 'main' });
    await waitFor(async () => (await t.db<{ startCommit: string | null }[]>`SELECT start_commit FROM agent_runs WHERE id = ${runId}`)[0]?.startCommit === commit);
    expect((await t.db<{ branch: string | null }[]>`SELECT branch FROM agent_runs WHERE id = ${runId}`)[0]?.branch).toBe(opts.branch ?? 'main');
  }
  await edit();
  dev.send({ t: 'run.done', runId, seq: 1, status: 'succeeded', result: 'Done', error: null });
  await waitFor(async () => (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, owner.token)).body.run.status === 'succeeded');
  await t.bus.idle();
  return runId;
}

describe('result reviews of device runs (PLQ-572)', () => {
  it('records a version from the device, shows its diff and commits the accepted version on the device', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token);
    const head = testGit(['rev-parse', 'HEAD'], repo);

    const runId = await deviceRun(dev, agent, async () => {
      await writeFile(join(repo, 'src', 'pay.ts'), 'export const a = 1;\nexport const b = 3;\n');
      await writeFile(join(repo, 'src', 'new.ts'), 'export {};\n');
    });
    const got = await waitFor(async () => (await api<{ review: ResultReview | null }>('GET', `/api/agents/runs/${runId}/review`, owner.token)).body.review);
    const row = await waitFor(async () => (await t.db<{ cwd: string; startCommit: string | null }[]>`SELECT cwd, start_commit FROM agent_runs WHERE id = ${runId}`).find((r) => !r.startCommit));
    expect(row.cwd).toBe(`device:${device.device.id}:${repo}`);
    expect(got).toMatchObject({ status: 'pending', latestVersion: 1, branch: 'main', canDecide: true });
    expect(got.versions[0]!.files.map((f) => [f.path, f.change])).toEqual([
      ['src/new.ts', 'added'],
      ['src/pay.ts', 'modified'],
    ]);
    expect(got.versions[0]).toMatchObject({ additions: 2, deletions: 1, runId });
    expect(testGit(['rev-parse', 'HEAD'], repo)).toBe(head);
    const mirror = deviceMirror(repo);
    expect(testGit(['for-each-ref', '--format=%(refname)', `refs/hive/results/${got.id}`], mirror).split('\n')).toEqual([`refs/hive/results/${got.id}/base`, `refs/hive/results/${got.id}/v1`]);
    await waitFor(() => testGit(['for-each-ref', 'refs/hive/runs'], mirror) === '');

    const diff = await api<{ diff: ResultDiff }>('GET', `/api/agents/reviews/${got.id}/diff?version=1`, owner.token);
    expect(diff.status).toBe(200);
    expect(reviewDiffResponseSchema.safeParse(diff.body).success).toBe(true);
    expect(diff.body.diff.files.find((f) => f.path === 'src/pay.ts')!.hunks[0]!.lines).toEqual([
      { kind: 'context', oldNo: 1, newNo: 1, text: 'export const a = 1;' },
      { kind: 'del', oldNo: 2, newNo: null, text: 'export const b = 2;' },
      { kind: 'add', oldNo: null, newNo: 2, text: 'export const b = 3;' },
    ]);
    const live = await api<{ worktree: RunWorktree }>('GET', `/api/agents/runs/${runId}/worktree`, owner.token);
    expect(live.body.worktree).toMatchObject({ available: true, base: 'review', reviewId: got.id });

    const accepted = await api<{ review: ResultReview }>('POST', `/api/agents/reviews/${got.id}/accept`, owner.token, { version: 1 });
    expect(accepted.status).toBe(200);
    await writeFile(join(repo, 'README.md'), 'changed by hand\n');
    expect((await api('POST', `/api/agents/reviews/${got.id}/merge`, owner.token, { version: 1 })).status).toBe(409);
    await writeFile(join(repo, 'README.md'), 'hello\n');

    const merged = await api<{ review: ResultReview }>('POST', `/api/agents/reviews/${got.id}/merge`, owner.token, { version: 1 });
    expect(merged.status).toBe(200);
    expect(reviewResponseSchema.safeParse(merged.body).success).toBe(true);
    expect(merged.body.review).toMatchObject({ status: 'merged', merge: { branch: 'main', pushed: true, pushError: null } });
    expect(testGit(['rev-parse', 'HEAD'], repo)).toBe(merged.body.review.merge!.commitSha);
    expect(testGit(['rev-parse', 'main'], remote)).toBe(merged.body.review.merge!.commitSha);
    expect(testGit(['log', '-1', '--format=%s', 'HEAD'], repo)).toContain('result v1 (accepted by Ola Owner)');
    expect(testGit(['status', '--porcelain'], repo)).toBe('');
    const push = dev.asked.find((a) => a.op === 'push');
    expect(push).toEqual({ op: 'push', branch: 'main', sha: merged.body.review.merge!.commitSha, githubRepo: 'acme/shop', cwd: repo });
    expect(dev.asked.some((a) => a.op === 'origin')).toBe(false);
    await dev.close();
  });

  it('refuses the merge when an older device ignores the trusted parent', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token);
    const runId = await deviceRun(
      dev,
      agent,
      async () => {
        await writeFile(join(repo, 'README.md'), 'hello from an old daemon\n');
      },
      { project: plainProjectId },
    );
    const got = await waitFor(async () => (await api<{ review: ResultReview | null }>('GET', `/api/agents/runs/${runId}/review`, owner.token)).body.review);
    expect((await api('POST', `/api/agents/reviews/${got.id}/accept`, owner.token, { version: 1 })).status).toBe(200);
    daemon.ignoresParent = true;
    try {
      const merged = await api<{ error: { message: string } }>('POST', `/api/agents/reviews/${got.id}/merge`, owner.token, { version: 1 });
      expect(merged.status).toBe(409);
      expect(merged.body.error.message).toContain('never reviewed');
      expect(dev.asked.some((a) => a.op === 'push')).toBe(false);
    } finally {
      daemon.ignoresParent = false;
      testGit(['reset', '-q', '--hard', 'HEAD~1'], repo);
      await dev.close();
    }
  });

  it('saves a later result on the previous merged result, never on unreviewed commits made after it', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token);
    const initial = testGit(['rev-parse', 'HEAD'], repo);
    const mergeVersion = async (runId: string): Promise<string> => {
      const got = await waitFor(async () => (await api<{ review: ResultReview | null }>('GET', `/api/agents/runs/${runId}/review`, owner.token)).body.review);
      expect((await api('POST', `/api/agents/reviews/${got.id}/accept`, owner.token, { version: 1 })).status).toBe(200);
      const merged = await api<{ review: ResultReview }>('POST', `/api/agents/reviews/${got.id}/merge`, owner.token, { version: 1 });
      expect(merged.status).toBe(200);
      return merged.body.review.merge!.commitSha!;
    };
    try {
      const first = await mergeVersion(await deviceRun(dev, agent, () => writeFile(join(repo, 'src', 'one.ts'), 'export const one = 1;\n'), { project: plainProjectId }));
      await writeFile(join(repo, 'secret.txt'), 'AKIA-AFTER-MERGE\n');
      testGit(['add', 'secret.txt'], repo);
      testGit(['commit', '-q', '--no-gpg-sign', '-m', 'unreviewed secret'], repo);
      const secret = testGit(['rev-parse', 'HEAD'], repo);
      testGit(['rm', '-q', 'secret.txt'], repo);
      testGit(['commit', '-q', '--no-gpg-sign', '-m', 'unreviewed removal'], repo);
      const second = await mergeVersion(await deviceRun(dev, agent, () => writeFile(join(repo, 'src', 'two.ts'), 'export const two = 2;\n'), { project: plainProjectId }));
      expect(testGit(['rev-parse', `${second}^`], repo)).toBe(first);
      expect(() => testGit(['merge-base', '--is-ancestor', secret, second], repo)).toThrow();
    } finally {
      testGit(['reset', '-q', '--hard', initial], repo);
      await dev.close();
    }
  });

  it('refuses a merge when the only earlier review was closed without a merge and unreviewed commits followed it', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token);
    const initial = testGit(['rev-parse', 'HEAD'], repo);
    const branch = `never-merged-${crypto.randomUUID().slice(0, 6)}`;
    testGit(['checkout', '-q', '-b', branch], repo);
    try {
      const rejectedRun = await deviceRun(dev, agent, () => writeFile(join(repo, 'src', 'rejected.ts'), 'export const rejected = 1;\n'), { project: plainProjectId, branch });
      const rejected = await waitFor(async () => (await api<{ review: ResultReview | null }>('GET', `/api/agents/runs/${rejectedRun}/review`, owner.token)).body.review);
      await t.db`UPDATE agent_result_reviews SET status = 'merged', merged_at = now() WHERE id = ${rejected.id}`;
      testGit(['add', 'src/rejected.ts'], repo);
      testGit(['commit', '-q', '--no-gpg-sign', '-m', 'unreviewed C1'], repo);
      const c1 = testGit(['rev-parse', 'HEAD'], repo);
      const runId = await deviceRun(dev, agent, () => writeFile(join(repo, 'src', 'accepted.ts'), 'export const accepted = 1;\n'), { project: plainProjectId, branch });
      const got = await waitFor(async () => (await api<{ review: ResultReview | null }>('GET', `/api/agents/runs/${runId}/review`, owner.token)).body.review);
      expect((await api('POST', `/api/agents/reviews/${got.id}/accept`, owner.token, { version: 1 })).status).toBe(200);
      expect((await api('POST', `/api/agents/reviews/${got.id}/merge`, owner.token, { version: 1 })).status).toBe(409);
      expect(() => testGit(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], remote)).toThrow();
      expect(() => testGit(['merge-base', '--is-ancestor', c1, 'main'], remote)).toThrow();
    } finally {
      testGit(['checkout', '-q', '-f', 'main'], repo);
      testGit(['reset', '-q', '--hard', initial], repo);
      testGit(['clean', '-qfd'], repo);
      testGit(['branch', '-q', '-D', branch], repo);
      await dev.close();
    }
  });

  it('quotes only the exact file a device patch names', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token);
    try {
      const runId = await deviceRun(dev, agent, () => writeFile(join(repo, 'src', 'quoted.ts'), 'export const quoted = 1;\n'), { project: plainProjectId });
      const comment = (path: string) => api('POST', `/api/agents/runs/${runId}/comments`, owner.token, { path, side: 'new', start: 1, end: 1, body: 'x' });
      expect((await comment('src')).status).toBe(400);
      expect((await comment('src/quoted.ts')).status).toBe(201);
      await writeFile(join(repo, 'src', 'a"b.ts'), 'export const quote = 1;\n');
      await writeFile(join(repo, 'src', 'tab\tname.ts'), 'export const tab = 1;\n');
      const odd = await deviceRun(dev, agent, () => writeFile(join(repo, 'src', 'quoted.ts'), 'export const quoted = 2;\n'), { project: plainProjectId });
      for (const path of ['src/a"b.ts', 'src/tab\tname.ts']) {
        expect((await api('POST', `/api/agents/runs/${odd}/comments`, owner.token, { path, side: 'new', start: 1, end: 1, body: 'x' })).status).toBe(201);
      }
    } finally {
      testGit(['checkout', '-q', '--', '.'], repo);
      testGit(['clean', '-qfd'], repo);
      await dev.close();
    }
  });

  it('answers a fixed message when the device fails to read the changes for a comment', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token);
    try {
      const runId = await deviceRun(dev, agent, () => writeFile(join(repo, 'src', 'quoted.ts'), 'export const quoted = 1;\n'), { project: plainProjectId });
      dev.failOp = 'patches';
      const res = await api<{ error: { message: string } }>('POST', `/api/agents/runs/${runId}/comments`, owner.token, { path: 'src/quoted.ts', side: 'new', start: 1, end: 1, body: 'x' });
      expect(res.status).toBe(410);
      expect(res.body.error.message).toBe('Could not read the changes');
      expect(dev.asked.some((r) => r.op === 'patches')).toBe(true);
    } finally {
      dev.failOp = null;
      testGit(['checkout', '-q', '--', '.'], repo);
      testGit(['clean', '-qfd'], repo);
      await dev.close();
    }
  });

  it('answers the same fixed message when the device fails to take the snapshot for a comment', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token);
    try {
      const runId = await deviceRun(dev, agent, () => writeFile(join(repo, 'src', 'quoted.ts'), 'export const quoted = 1;\n'), { project: plainProjectId });
      dev.failOp = 'snapshot';
      const res = await api<{ error: { message: string } }>('POST', `/api/agents/runs/${runId}/comments`, owner.token, { path: 'src/quoted.ts', side: 'new', start: 1, end: 1, body: 'x' });
      expect(res.status).toBe(410);
      expect(res.body.error.message).toBe('Could not read the changes');
      expect(dev.asked.some((r) => r.op === 'snapshot')).toBe(true);
    } finally {
      dev.failOp = null;
      testGit(['checkout', '-q', '--', '.'], repo);
      testGit(['clean', '-qfd'], repo);
      await dev.close();
    }
  });

  it('asks an older device to update before saving a result, without asking it to commit', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token, ['seq', 'resume', 'approvals', 'steer', 'repo_paths', 'result_snapshots']);
    const head = testGit(['rev-parse', 'HEAD'], repo);
    try {
      const runId = await deviceRun(dev, agent, () => writeFile(join(repo, 'README.md'), 'hello from an older core\n'), { project: plainProjectId });
      const got = await waitFor(async () => (await api<{ review: ResultReview | null }>('GET', `/api/agents/runs/${runId}/review`, owner.token)).body.review);
      expect((await api('POST', `/api/agents/reviews/${got.id}/accept`, owner.token, { version: 1 })).status).toBe(200);
      const merged = await api<{ error: { message: string } }>('POST', `/api/agents/reviews/${got.id}/merge`, owner.token, { version: 1 });
      expect(merged.status).toBe(409);
      expect(merged.body.error.message).toContain('Update Hive5 Core on this device');
      expect(dev.asked.some((a) => a.op === 'commitToBranch')).toBe(false);
      expect(testGit(['rev-parse', 'HEAD'], repo)).toBe(head);
    } finally {
      testGit(['checkout', '-q', '--', 'README.md'], repo);
      await dev.close();
    }
  });

  it('does not ask the device to push a repository that is not on GitHub', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token);
    const runId = await deviceRun(
      dev,
      agent,
      async () => {
        await writeFile(join(repo, 'README.md'), 'hello from notes\n');
      },
      { project: plainProjectId },
    );
    const got = await waitFor(async () => (await api<{ review: ResultReview | null }>('GET', `/api/agents/runs/${runId}/review`, owner.token)).body.review);
    expect((await api('POST', `/api/agents/reviews/${got.id}/accept`, owner.token, { version: 1 })).status).toBe(200);
    const merged = await api<{ review: ResultReview }>('POST', `/api/agents/reviews/${got.id}/merge`, owner.token, { version: 1 });
    expect(merged.status).toBe(200);
    expect(merged.body.review.merge).toMatchObject({ pushed: false, pullRequestUrl: null });
    expect(merged.body.review.merge!.pushError).toContain('not linked to GitHub');
    expect(dev.asked.some((a) => a.op === 'push')).toBe(false);
    testGit(['reset', '-q', '--hard', 'HEAD~1'], repo);
    await dev.close();
  });

  it('checks what the device sends and says when the device is out of reach', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token);
    const runId = await deviceRun(dev, agent, async () => {
      await writeFile(join(repo, 'src', 'pay.ts'), 'export const a = 5;\n');
    });
    const review = await waitFor(async () => (await api<{ review: ResultReview | null }>('GET', `/api/agents/runs/${runId}/review`, owner.token)).body.review);
    expect(review.latestVersion).toBe(1);

    dev.evil = true;
    const bad = await api<{ error: { message: string } }>('GET', `/api/agents/reviews/${review.id}/diff?version=1`, owner.token);
    expect(bad.status).toBe(410);
    expect(bad.body.error.message).toContain('invalid answer');
    expect(
      deviceReviewResultSchemas.files.safeParse({ files: Array.from({ length: 301 }, () => ({ path: 'a', oldPath: null, change: 'added', additions: 0, deletions: 0, binary: false })) }).success,
    ).toBe(false);
    expect(deviceReviewResultSchemas.patches.safeParse({ patches: [{ path: 'a', patch: 'x'.repeat(300 * 1024) }] }).success).toBe(false);
    expect(deviceReviewResultSchemas.commit.safeParse({ sha: 'HEAD~1' }).success).toBe(false);
    dev.evil = false;

    await dev.close();
    await waitFor(
      async () => (await api<{ devices: { id: string; online: boolean }[] }>('GET', '/api/runners/devices', owner.token)).body.devices.find((d) => d.id === device.device.id)?.online === false,
    );
    const offline = await api<{ error: { message: string } }>('GET', `/api/agents/reviews/${review.id}/diff?version=1`, owner.token);
    expect(offline.status).toBe(503);
    expect(offline.body.error.message).toContain('offline');
    expect((await api<{ review: ResultReview }>('GET', `/api/agents/reviews/${review.id}`, owner.token)).body.review.latestVersion).toBe(1);
    const live = await api<{ worktree: RunWorktree }>('GET', `/api/agents/runs/${runId}/worktree`, owner.token);
    expect(live.body.worktree).toMatchObject({ available: false });
    expect(live.body.worktree.reason).toContain('offline');
    testGit(['checkout', '-q', '--', '.'], repo);
  });

  it('keeps no review for devices without the feature (older Hive5 Core)', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token, ['seq', 'resume', 'approvals', 'steer', 'repo_paths']);
    const runId = await deviceRun(dev, agent, async () => writeFile(join(repo, 'README.md'), 'old device\n'), { snapshot: 'unsupported' });
    const [row] = await t.db<{ cwd: string | null; startCommit: string | null }[]>`SELECT cwd, start_commit FROM agent_runs WHERE id = ${runId}`;
    expect(row).toEqual({ cwd: null, startCommit: null });
    expect((await api<{ review: ResultReview | null }>('GET', `/api/agents/runs/${runId}/review`, owner.token)).body.review).toBeNull();
    expect(dev.messages.some((m) => m.t === 'review.git')).toBe(false);
    testGit(['checkout', '-q', '--', '.'], repo);
    await dev.close();
  });

  it('knows the working directory when the first approval follows the snapshot at once', async () => {
    const { device, agent } = await deviceAgent();
    const dev = new Device();
    await dev.connect(device.token);
    const ask = async (withSnapshot: boolean): Promise<string> => {
      const runId = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, owner.token, { prompt: 'Clean up', projectId })).body.run.id;
      await dev.next('run.start', (m) => m.job.runId === runId);
      const { commit, head } = await snapshotBeforeTurn(repo, runId);
      dev.send({ t: 'run.accepted', runId, sandbox: 'bwrap' });
      if (withSnapshot) dev.send({ t: 'run.snapshot', runId, cwd: repo, commit, head, branch: 'main' });
      dev.send({ t: 'run.approval.request', runId, seq: 1, requestId: `ask-${runId}`, tool: 'Bash', input: { command: `rm -r ${repo}/dist` }, title: 'Run command' });
      return runId;
    };
    const known = await ask(true);
    expect(await dev.next('run.approval.decision', (m) => m.runId === known)).toMatchObject({ decision: 'allow' });
    const unknown = await ask(false);
    const stopped = await waitFor(async () => (await t.db<{ stopRule: { id: string } | null }[]>`SELECT stop_rule FROM agent_approvals WHERE run_id = ${unknown} AND status = 'pending'`)[0]);
    expect(stopped.stopRule).toMatchObject({ id: 'rm_recursive' });
    for (const runId of [known, unknown]) dev.send({ t: 'run.done', runId, seq: 2, status: 'succeeded', result: 'Done', error: null });
    await waitFor(async () => (await t.db`SELECT 1 FROM agent_runs WHERE id = ANY(${[known, unknown]}::uuid[]) AND status = 'succeeded'`).length === 2);
    await t.bus.idle();
    await dev.close();
  });
});
