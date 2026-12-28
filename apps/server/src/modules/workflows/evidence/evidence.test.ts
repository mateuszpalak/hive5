import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  evidencePackResponseSchema,
  type AgentsService,
  type ChatService,
  type EvidencePack,
  type GithubMerges,
  type GithubPullReads,
  type Id,
  type ResultVersionRef,
  type TasksService,
  type WorkflowGraph,
  type WorkflowNode,
} from '@hive/contracts';
import { FakeRunners } from '../../../../test/fake-runners.ts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import type { WorkflowEngine } from '../engine.ts';
import { workflowsInternals } from '../index.ts';
import { agentFixture, FakeAgents, FakeChat, FakeTasks } from '../test-fakes.ts';
import type { WorkflowRunView } from '../types.ts';
import { EVIDENCE_FILES_NS, sweepEvidenceFiles } from './files.ts';

interface Person {
  token: string;
  id: Id;
}

let t: TestApp;
let owner: Person;
let colleague: Person;
let outsider: Person;
let orgId: Id;
let projectId: Id;
let prd: string;
let qa: string;
const agents = new FakeAgents();
const ci = { tree: 'tree-1', state: 'success' as 'success' | 'failure', queries: [] as object[] };

const engine = (): WorkflowEngine => workflowsInternals.get(t.services)!.engine;
const node = (id: string, kind: WorkflowNode['kind'], config: WorkflowNode['config'] = {}): WorkflowNode => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });
const agentNode = (id: string, config: WorkflowNode['config']) => node(id, 'agent', { agentSlug: id, instruction: 'Do it', workspace: 'none', ...config });
const EVIDENCE = { evidence: { criteria: 'prd' } };

const graph = (evidence: object = EVIDENCE): WorkflowGraph => ({
  nodes: [
    node('start', 'start'),
    agentNode('pm', { artifact: { name: 'prd', title: 'PRD' } }),
    node('gate_prd', 'approval', { approvers: 'starter', criteria: 'ok', requiredArtifacts: ['prd'] }),
    agentNode('dev', {}),
    agentNode('qa', { ...evidence }),
    node('gate_release', 'approval', { approvers: 'starter', criteria: 'ok', ...evidence }),
    node('end', 'end'),
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'pm' },
    { id: 'e2', source: 'pm', target: 'gate_prd' },
    { id: 'e3', source: 'gate_prd', target: 'dev', condition: 'approve' },
    { id: 'e4', source: 'gate_prd', target: 'pm', condition: 'reject' },
    { id: 'e5', source: 'dev', target: 'qa' },
    { id: 'e6', source: 'qa', target: 'gate_release' },
    { id: 'e7', source: 'gate_release', target: 'end', condition: 'approve' },
    { id: 'e8', source: 'gate_release', target: 'dev', condition: 'reject' },
  ],
});

const call = (method: 'GET' | 'POST', url: string, as: Person, payload?: object) => t.app.inject({ method, url, headers: t.bearer(as.token), ...(payload ? { payload } : {}) });

async function startRun(g: WorkflowGraph = graph()): Promise<Id> {
  const created = await call('POST', '/api/workflows', owner, { name: 'Delivery', graph: g, projectId });
  expect(created.statusCode, created.body).toBe(201);
  const started = await call('POST', `/api/workflows/${created.json().workflow.id}/runs`, owner, { projectId });
  expect(started.statusCode, started.body).toBe(201);
  return started.json().run.id;
}

async function waitAt(runId: Id, nodeId: string, attempt = 1): Promise<WorkflowRunView> {
  const deadline = Date.now() + 5000;
  for (;;) {
    await engine().idle();
    const run = (await t.services.workflows.getRun(runId)) as WorkflowRunView;
    if (run.steps.some((s) => s.nodeId === nodeId && s.attempt === attempt && s.status === 'blocked')) return run;
    if (Date.now() > deadline) throw new Error(`${nodeId} was not reached: ${run.status} ${run.error}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function decide(runId: Id, nodeId: string, decision: 'approve' | 'reject'): Promise<void> {
  const res = await call('POST', `/api/workflows/runs/${runId}/approvals/${nodeId}`, owner, { decision, comment: 'x' });
  expect(res.statusCode, res.body).toBe(200);
}

async function toRelease(): Promise<Id> {
  const runId = await startRun();
  await waitAt(runId, 'gate_prd');
  await decide(runId, 'gate_prd', 'approve');
  await waitAt(runId, 'gate_release');
  return runId;
}

async function packOf(runId: Id): Promise<EvidencePack> {
  const res = await call('GET', `/api/workflows/runs/${runId}/evidence`, owner);
  expect(res.statusCode, res.body).toBe(200);
  const { pack } = evidencePackResponseSchema.parse(res.json());
  if (!pack) throw new Error('no evidence pack');
  return pack;
}

const statuses = (pack: EvidencePack) => Object.fromEntries(pack.criteria.map((c) => [c.id, c.status]));
const version = (n: number): ResultVersionRef => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  version: n,
  runId: '00000000-0000-4000-8000-0000000000aa',
  commitSha: `c${n}`,
  treeSha: `tree-${n}`,
  createdAt: '2026-12-28T10:00:00.000Z',
});

interface Upload {
  name: string;
  body: Buffer<ArrayBuffer>;
}

function add(runId: Id, as: Person, fields: Record<string, string>, file?: Upload) {
  const boundary = 'hive-test';
  const parts = Object.entries(fields).map(([k, v]) => Buffer.from(`--${boundary}\r\ncontent-disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  if (file) parts.push(Buffer.from(`--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="${file.name}"\r\ncontent-type: image/png\r\n\r\n`), file.body, Buffer.from('\r\n'));
  return t.app.inject({
    method: 'POST',
    url: `/api/workflows/runs/${runId}/evidence`,
    headers: { ...t.bearer(as.token), 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([...parts, Buffer.from(`--${boundary}--\r\n`)]),
  });
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const report = (criteria: object[], extra: object = {}) => `Done.\n\n\`\`\`json\n${JSON.stringify({ passed: true, criteria, ...extra })}\n\`\`\``;
const claim = (id: string) => ({ id, status: 'proven', note: 'ran the tests', proofs: [{ kind: 'command', command: 'npm test', exitCode: 0 }] });

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows', 'files'], env: {} });
  t.services.provide('agents', agents as unknown as AgentsService);
  t.services.provide('chat', new FakeChat() as unknown as ChatService);
  t.services.provide('tasks', new FakeTasks(t.bus) as unknown as TasksService);
  t.services.provide('github', {
    async access() {
      return { repo: null, token: null };
    },
    async ciChecks(_org, q) {
      ci.queries.push(q);
      return { configured: true, repo: q.repo ?? null, ref: 'head', treeSha: ci.tree, checks: [{ name: 'e2e', state: ci.state, url: 'https://github.com/acme/shop/runs/1' }] };
    },
    defaultBranchHead: async () => ({ ok: false, reason: 'not_connected' }),
    listFiles: async () => ({ ok: false, reason: 'not_connected' }),
    readBlob: async () => ({ ok: false, reason: 'not_connected' }),
    pullRequest: async () => null,
    pulls: {} as GithubPullReads,
    merges: {} as GithubMerges,
  });
  const person = async (name: string): Promise<Person> => {
    const s = await t.login(`${name}@evidence.test`, name);
    return { token: s.token, id: s.user.id };
  };
  owner = await person('ola');
  colleague = await person('cezary');
  outsider = await person('zenon');
  const orgs = (await call('GET', '/api/orgs', owner)).json() as { orgs: { id: Id }[] };
  orgId = orgs.orgs[0]!.id;
  await t.db`DELETE FROM org_members WHERE org_id = ${orgId} AND user_id = ${outsider.id}`;
  projectId = (await call('POST', '/api/projects', owner, { name: 'Shop' })).json().project.id;
  const runners = new FakeRunners();
  runners.add(owner.id, orgId);
  t.services.provide('runners', runners.service());
  agents.add(agentFixture(orgId, 'pm', 'PM'), () => ({ result: prd }));
  agents.add(agentFixture(orgId, 'dev', 'Dev'), () => ({ result: '```json\n{"prUrl":"https://github.com/acme/shop/pull/7"}\n```' }));
  agents.add(agentFixture(orgId, 'qa', 'Tester'), () => ({ result: qa }));
});

afterAll(() => t.close());

beforeEach(() => {
  agents.resultVersion = version(1);
  ci.tree = 'tree-1';
  ci.state = 'success';
  ci.queries = [];
  prd = '- **AC-1 (R-1)**: export works\n- **AC-2 (R-1)**: empty export works\n- **AC-3 (R-2)**: access is checked';
  qa = report([claim('AC-1'), { id: 'AC-2', status: 'failed', note: 'crashes' }], { risks: ['slow networks'], source: 'person' });
});

describe('the evidence pack of a run', () => {
  it('follows every approved criterion and shows the word of the agent as a claim', async () => {
    const runId = await toRelease();
    const pack = await packOf(runId);
    expect(statuses(pack)).toEqual({ 'AC-1': 'claimed', 'AC-2': 'failed', 'AC-3': 'not_checked' });
    expect(pack.summary).toEqual({ total: 3, proven: 0, claimed: 1, failed: 1, notChecked: 1 });
    expect(pack.criteria[0]!.entries[0]).toMatchObject({ source: 'agent', authorName: 'Tester', version: 1, outdated: false });
    expect(pack.document).toMatchObject({ name: 'prd', state: 'approved', changedAfterApproval: false });
    expect(pack.risks).toEqual([{ text: 'slow networks', from: 'qa' }]);
    expect(agents.callsFor('qa').at(-1)!.options.prompt).toContain('- AC-3: access is checked');
  });

  it('leaves the decision to the person: a failed criterion neither blocks nor approves the gate', async () => {
    const runId = await toRelease();
    expect((await t.services.workflows.getRun(runId))!.status).toBe('blocked');
    await decide(runId, 'gate_release', 'approve');
    await engine().idle();
    expect((await t.services.workflows.getRun(runId))!.status).toBe('succeeded');
  });

  it('shows a QA answer without a report as not checked', async () => {
    qa = 'All good, everything passed!';
    expect((await packOf(await toRelease())).summary).toMatchObject({ notChecked: 3, claimed: 0, proven: 0 });
  });

  it('marks proof as outdated after a new version and after the step starts again', async () => {
    const runId = await toRelease();
    agents.resultVersion = version(2);
    const next = await packOf(runId);
    expect(next.summary).toMatchObject({ notChecked: 3 });
    expect(next.criteria[0]).toMatchObject({ outdated: true, entries: [{ outdated: true, version: 1 }] });

    agents.resultVersion = null;
    const other = await toRelease();
    expect(statuses(await packOf(other))['AC-1']).toBe('claimed');
    qa = report([]);
    await decide(other, 'gate_release', 'reject');
    await waitAt(other, 'gate_release', 2);
    expect((await packOf(other)).criteria[0]).toMatchObject({ status: 'not_checked', outdated: true });
  });

  it('keeps following the approved document and says that it changed', async () => {
    const runId = await toRelease();
    await call('POST', `/api/workflows/runs/${runId}/artifacts`, owner, { name: 'prd', body: '- **AC-1**: export works' });
    const pack = await packOf(runId);
    expect(pack.document.changedAfterApproval).toBe(true);
    expect(pack.criteria).toHaveLength(3);
  });

  it('shows criteria that a later approved document dropped or reworded, and entries for unknown ones', async () => {
    qa = report([claim('AC-1'), claim('AC-2'), claim('AC-77')]);
    const runId = await toRelease();
    const [artifact] = await t.db<{ id: Id }[]>`
      INSERT INTO workflow_artifacts (run_id, name, title, body, created_by_kind) VALUES (${runId}, 'prd', 'PRD', '- **AC-1**: export works in every browser', 'system') RETURNING id`;
    expect(artifact).toBeDefined();
    await t.db`
      INSERT INTO workflow_approvals (run_id, step_id, org_id, node_id, title, criteria, approver_ids, mode, required_artifacts, status, decided_at)
      SELECT run_id, step_id, org_id, node_id, title, criteria, approver_ids, mode, required_artifacts, 'approved', now() + interval '1 second'
      FROM workflow_approvals WHERE run_id = ${runId} AND node_id = 'gate_prd'`;
    const pack = await packOf(runId);
    expect(statuses(pack)).toEqual({ 'AC-1': 'not_checked' });
    expect(pack.removed.map((c) => c.id)).toEqual(['AC-2', 'AC-3']);
    expect(pack.unmatched.map((e) => [e.criterionId, e.criterionText])).toEqual([
      ['AC-1', 'export works'],
      ['AC-2', 'empty export works'],
      ['AC-77', null],
    ]);
  });

  it('attaches nothing to an id that the document uses twice', async () => {
    prd = '- **AC-1**: one\n- **AC-1**: two';
    qa = report([claim('AC-1')]);
    const pack = await packOf(await toRelease());
    expect(pack.duplicateIds).toEqual(['AC-1']);
    expect(pack.summary).toMatchObject({ total: 2, notChecked: 2 });
  });

  it('keeps the criteria and the evidence of copied steps in a revision run', async () => {
    const g = graph();
    g.nodes.push(node('pick', 'decision', { question: 'Which way?' }));
    g.edges = [
      ...g.edges.filter((e) => e.id !== 'e6'),
      { id: 'e6', source: 'qa', target: 'pick' },
      { id: 'a', source: 'pick', target: 'gate_release', condition: 'Release' },
      { id: 'b', source: 'pick', target: 'end', condition: 'Drop' },
    ];
    const runId = await startRun(g);
    await waitAt(runId, 'gate_prd');
    await decide(runId, 'gate_prd', 'approve');
    await waitAt(runId, 'pick');
    const chosen = await call('POST', `/api/workflows/runs/${runId}/steps/pick/choose`, owner, { key: 'B' });
    expect(chosen.statusCode, chosen.body).toBe(200);
    await engine().idle();
    const { run } = await t.services.workflows.startRevision({ runId, nodeId: 'pick', key: 'A', actingUserId: owner.id, via: 'app', requestId: crypto.randomUUID(), decisionId: null, comment: 'x' });
    await waitAt(run.id, 'gate_release');
    const pack = await packOf(run.id);
    expect(pack.document.state).toBe('approved');
    expect(statuses(pack)).toEqual({ 'AC-1': 'claimed', 'AC-2': 'failed', 'AC-3': 'not_checked' });
    expect(pack.version?.number).toBe(1);
  });

  it('gives workflows without the setting no pack', async () => {
    const runId = await startRun(graph({}));
    await waitAt(runId, 'gate_prd');
    await decide(runId, 'gate_prd', 'approve');
    await waitAt(runId, 'gate_release');
    expect((await call('GET', `/api/workflows/runs/${runId}/evidence`, owner)).json()).toEqual({ pack: null });
    expect(agents.callsFor('qa').at(-1)!.options.prompt).not.toContain('Evidence for every');
  });
});

describe('CI checks in the pack', () => {
  beforeEach(async () => {
    prd = '- **AC-1**: export works (CI: e2e)\n- **AC-2**: opens';
    qa = report([{ id: 'AC-2', status: 'proven', proofs: [{ kind: 'ci', check: 'e2e' }] }]);
  });

  it('reads the state from GitHub for a pull request in a repository of the project only', async () => {
    const foreign = await packOf(await toRelease());
    expect(foreign.ci.state).toBe('no_target');
    expect(ci.queries).toEqual([]);
    expect(statuses(foreign)).toEqual({ 'AC-1': 'not_checked', 'AC-2': 'claimed' });

    const repo = await call('POST', `/api/projects/${projectId}/repos`, owner, { name: 'shop', sourceKind: 'github', source: 'acme/shop' });
    expect(repo.statusCode, repo.body).toBeLessThan(300);
    const pack = await packOf(await toRelease());
    expect(ci.queries).toMatchObject([{ repo: 'acme/shop', pullNumber: 7, withTree: true }]);
    expect(pack.criteria[0]).toMatchObject({ status: 'proven', source: 'ci', ciCheck: { state: 'success', sameVersion: true } });
    expect(pack.criteria[1]).toMatchObject({ status: 'claimed', source: 'agent' });
  });

  it('does not count a check on other files', async () => {
    agents.resultVersion = version(2);
    const pack = await packOf(await toRelease());
    expect(pack.criteria[0]).toMatchObject({ status: 'not_checked', ciCheck: { state: 'success', sameVersion: false } });
  });
});

describe('proof added by a person', () => {
  const fieldsFor = (pack: EvidencePack, id: string, over: Record<string, string> = {}) => ({
    criterionKey: pack.criteria.find((c) => c.id === id)!.key,
    versionId: pack.version!.id,
    status: 'proven',
    note: 'I exported a file',
    ...over,
  });

  it('proves a criterion with a note, a link and an image that only participants can open', async () => {
    const runId = await toRelease();
    const res = await add(runId, owner, fieldsFor(await packOf(runId), 'AC-3', { url: 'https://example.com/log' }), { name: '../shot.png', body: PNG });
    expect(res.statusCode, res.body).toBe(201);
    const pack = await packOf(runId);
    const criterion = pack.criteria[2]!;
    expect(criterion).toMatchObject({ status: 'proven', source: 'person', entries: [{ authorName: 'ola', note: 'I exported a file' }] });
    const file = criterion.entries[0]!.proofs.find((p) => p.kind === 'file')!;
    expect(file).toMatchObject({ name: 'shot.png', mimeType: 'image/png', size: PNG.length });

    const opened = await call('GET', file.url, owner);
    expect(opened.statusCode).toBe(200);
    expect(opened.rawPayload.equals(PNG)).toBe(true);
    expect(opened.headers).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' });
    expect(opened.headers['content-security-policy']).toContain('sandbox');
    const ranged = await t.app.inject({ method: 'GET', url: file.url, headers: { ...t.bearer(owner.token), range: 'bytes=0-3' } });
    expect([ranged.statusCode, ranged.rawPayload.length]).toEqual([206, 4]);

    expect((await call('GET', file.url, colleague)).statusCode).toBe(403);
    expect((await call('GET', file.url, outsider)).statusCode).toBeGreaterThanOrEqual(403);
    expect((await t.app.inject({ method: 'GET', url: file.url })).statusCode).toBe(401);
    const otherRun = await toRelease();
    expect((await call('GET', file.url.replace(runId, otherRun), owner)).statusCode).toBe(404);
  });

  it('refuses people who only see the status, and the service gives them nothing', async () => {
    const runId = await toRelease();
    const pack = await packOf(runId);
    expect((await call('GET', `/api/workflows/runs/${runId}/evidence`, colleague)).statusCode).toBe(403);
    expect((await call('GET', `/api/workflows/runs/${runId}/evidence`, outsider)).statusCode).toBeGreaterThanOrEqual(403);
    expect((await add(runId, colleague, fieldsFor(pack, 'AC-1'))).statusCode).toBe(403);
    expect(await t.services.workflows.evidencePack({ runId, viewerId: colleague.id })).toBeNull();
    expect(await t.services.workflows.evidencePack({ runId, viewerId: outsider.id })).toBeNull();
    expect((await t.services.workflows.evidencePack({ runId, viewerId: owner.id }))!.summary.total).toBe(3);
  });

  it('refuses unsafe links, other file types, empty proof and a version the person did not see', async () => {
    const runId = await toRelease();
    const pack = await packOf(runId);
    expect((await add(runId, owner, fieldsFor(pack, 'AC-1', { url: 'javascript:alert(1)' }))).statusCode).toBe(400);
    expect((await add(runId, owner, fieldsFor(pack, 'AC-1'), { name: 'shot.png', body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>') })).statusCode).toBe(400);
    expect((await add(runId, owner, fieldsFor(pack, 'AC-1'), { name: 'page.html', body: Buffer.from('<!doctype html><html></html>') })).statusCode).toBe(400);
    expect((await add(runId, owner, fieldsFor(pack, 'AC-1', { note: '' }))).statusCode).toBe(400);
    expect((await add(runId, owner, fieldsFor(pack, 'AC-1', { criterionKey: 'AC-9:x' }))).statusCode).toBe(409);
    agents.resultVersion = version(2);
    expect((await add(runId, owner, fieldsFor(pack, 'AC-1'))).statusCode).toBe(409);
    expect((await packOf(runId)).criteria[0]!.entries).toHaveLength(1);
    expect(await t.db`SELECT 1 FROM workflow_evidence_files WHERE run_id = ${runId}`).toHaveLength(0);
  });

  it('refuses a file over the limit and an API token', async () => {
    const runId = await toRelease();
    const fields = fieldsFor(await packOf(runId), 'AC-1');
    const big = Buffer.concat([PNG, Buffer.alloc(25 * 1024 * 1024)]);
    expect((await add(runId, owner, fields, { name: 'big.png', body: big })).statusCode).toBe(413);
    const token = await call('POST', '/api/me/tokens', owner, { name: 'script' });
    expect(token.statusCode, token.body).toBeLessThan(300);
    expect((await add(runId, { ...owner, token: token.json().token }, fields)).statusCode).toBe(403);
  });

  it('removes files that no run holds any more', async () => {
    const runId = await toRelease();
    const unique = Buffer.concat([PNG, Buffer.from(runId)]);
    expect((await add(runId, owner, fieldsFor(await packOf(runId), 'AC-1'), { name: 'a.png', body: unique })).statusCode).toBe(201);
    const [file] = await t.db<{ sha256: string }[]>`SELECT sha256 FROM workflow_evidence_files WHERE run_id = ${runId}`;
    const { ctx } = workflowsInternals.get(t.services)!;
    await sweepEvidenceFiles(ctx, 0);
    expect(await ctx.services.files.has(EVIDENCE_FILES_NS, file!.sha256)).toBe(true);
    await t.db`DELETE FROM workflow_runs WHERE id = ${runId}`;
    await sweepEvidenceFiles(ctx, 0);
    expect(await ctx.services.files.has(EVIDENCE_FILES_NS, file!.sha256)).toBe(false);
  });
});
