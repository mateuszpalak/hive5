import { describe, expect, it } from 'vitest';
import type { CiChecksResult, EvidenceBrowserCheck, EvidenceCommandCheck, EvidenceEntry, WorkflowGraph } from '@hive/contracts';
import { approvalChanges, validateGraph } from '../graph.ts';
import { evidenceCiOf } from './ci.ts';
import { duplicateIds, parseCriteria } from './criteria.ts';
import { evidenceInstructions, parseReport, parseRisks } from './report.ts';
import { criterionVerdict } from './status.ts';

const brief = (md: string) => parseCriteria(md).map(({ id, text, ciCheck }) => ({ id, text, ciCheck }));

describe('acceptance criteria of a document', () => {
  it('reads the prescribed list with its continuation lines and stops at the next block', () => {
    expect(
      brief(
        [
          '## Requirements',
          '- **R-1 (MUST)**: export, see AC-1',
          '## Acceptance criteria',
          '- **AC-1 (R-1)**: *Given* a report, *when* I export it, *then* I get a CSV.',
          '  - also with 0 rows',
          '- **AC-2 (R-2):** The file opens',
          'in a spreadsheet.',
          '',
          'AC-1 is the most important one.',
          '1. AC-3: Plain form (CI: test (ubuntu, 26))',
          '- AC-1 covers R-1',
        ].join('\n'),
      ),
    ).toEqual([
      { id: 'AC-1', text: 'Given a report, when I export it, then I get a CSV.\n- also with 0 rows', ciCheck: null },
      { id: 'AC-2', text: 'The file opens\nin a spreadsheet.', ciCheck: null },
      { id: 'AC-3', text: 'Plain form', ciCheck: 'test (ubuntu, 26)' },
    ]);
  });

  it('reads headings, and a table only when there is no list', () => {
    expect(brief('### AC-1: Title\n\nGiven a thing.\n\n### Other\ntext')).toEqual([{ id: 'AC-1', text: 'Title\nGiven a thing.', ciCheck: null }]);
    expect(brief('| ID | Text |\n|---|---|\n| AC-1 | works |')).toEqual([{ id: 'AC-1', text: 'works', ciCheck: null }]);
    expect(brief('- **AC-1**: works\n\n| AC-1 | e2e |')).toHaveLength(1);
    expect(brief('```\n- **AC-9**: an example\n```')).toEqual([]);
  });

  it('reads the command of the device and the CI check in any order, without changing the key', () => {
    const marks = (line: string) => parseCriteria(`- **AC-1**: works ${line}`).map(({ key, text, ciCheck, deviceCheck }) => ({ key, text, ciCheck, deviceCheck }))[0];
    const { key } = parseCriteria('- **AC-1**: works')[0]!;
    expect(marks('(Device: tests)')).toEqual({ key, text: 'works', ciCheck: null, deviceCheck: 'tests' });
    expect(marks('(CI: test (ubuntu, 26)) (device: tests).')).toEqual({ key, text: 'works', ciCheck: 'test (ubuntu, 26)', deviceCheck: 'tests' });
    expect(marks('(Device: tests) (CI: test (ubuntu, 26))')).toEqual({ key, text: 'works', ciCheck: 'test (ubuntu, 26)', deviceCheck: 'tests' });
    expect(marks('(Device: a) (Device: b)')).toMatchObject({ text: 'works (Device: a)', deviceCheck: 'b' });
  });

  it('keeps every criterion of a repeated id and changes the key with the text', () => {
    const twice = parseCriteria('- **AC-1**: a\n- **AC-1**: b\n- **AC-1**: b');
    expect(new Set(twice.map((c) => c.key)).size).toBe(3);
    expect(duplicateIds(twice)).toEqual(['AC-1']);
    expect(parseCriteria('- **AC-1**: a')[0]!.key).toBe(twice[0]!.key);
  });
});

describe('the report of an agent', () => {
  it('keeps known fields only and refuses unsafe links, files and stronger sources', () => {
    const [entry] = parseReport({
      criteria: [
        {
          id: 'ac-1',
          status: 'proven',
          source: 'ci',
          verified: true,
          note: 'ok\u0000',
          proofs: [
            { kind: 'link', url: 'javascript:alert(1)' },
            { kind: 'link', url: 'https://ci.example/1', label: 'Log' },
            { kind: 'file', fileId: 'x' },
            { kind: 'device', command: 'npm test', exitCode: 0 },
            { kind: 'ci', check: 'build', state: 'success' },
            { kind: 'command', command: 'npm test', exitCode: '0', output: 'x'.repeat(9000) },
          ],
        },
      ],
    });
    expect(entry).toMatchObject({
      id: 'AC-1',
      status: 'proven',
      note: 'ok',
      proofs: [
        { kind: 'link', url: 'https://ci.example/1', label: 'Log' },
        { kind: 'ci', check: 'build' },
        { kind: 'command', command: 'npm test', exitCode: null },
      ],
    });
    expect(Object.keys(entry!)).toEqual(['id', 'status', 'note', 'proofs']);
    expect(JSON.stringify(entry).length).toBeLessThan(5000);
  });

  it('takes the worst status when a criterion is reported twice and treats unknown words as not checked', () => {
    expect(
      parseReport({
        criteria: [
          { id: 'AC-1', status: 'proven' },
          { id: 'AC-1', status: 'failed' },
          { id: 'AC-2', status: 'probably' },
        ],
      }).map((r) => r.status),
    ).toEqual(['failed', 'not_checked']);
    expect(parseReport(null)).toEqual([]);
    expect(parseReport({ criteria: 'all good' })).toEqual([]);
    expect(parseRisks({ risks: ['slow network', 3, ''] })).toEqual(['slow network']);
  });

  it('names every criterion in the prompt', () => {
    expect(evidenceInstructions('prd', parseCriteria('- **AC-1**: a\n- **AC-2**: b (CI: build)'))).toMatch(/- AC-1: a\n- AC-2: b \(CI check: build\)/);
  });
});

const entry = (over: Partial<EvidenceEntry>): EvidenceEntry => ({
  id: crypto.randomUUID(),
  source: 'agent',
  status: 'proven',
  note: null,
  proofs: [{ kind: 'command', command: 'npm test', exitCode: 0, output: null }],
  authorName: null,
  agentRunId: null,
  version: 1,
  outdated: false,
  createdAt: '2026-12-28T10:00:00.000Z',
  ...over,
});
const later = '2026-12-28T11:00:00.000Z';
const ciProof = (state: 'success' | 'failure' | 'pending' | 'unknown', sameVersion = true) => ({ kind: 'ci' as const, check: 'build', state, url: null, sameVersion });

describe('the status of a criterion', () => {
  it('never calls the claim of an agent proven', () => {
    expect(criterionVerdict([entry({})], null)).toEqual({ status: 'claimed', source: 'agent', outdated: false });
    expect(criterionVerdict([entry({ proofs: [] })], null)).toMatchObject({ status: 'not_checked' });
    expect(criterionVerdict([entry({ proofs: [ciProof('success')] })], null)).toMatchObject({ status: 'claimed' });
  });

  it('is not checked without an entry or with outdated ones only', () => {
    expect(criterionVerdict([], null)).toEqual({ status: 'not_checked', source: null, outdated: false });
    expect(criterionVerdict([entry({ outdated: true }), entry({ source: 'person', outdated: true })], null)).toEqual({ status: 'not_checked', source: null, outdated: true });
  });

  it('is proven by a person or by the CI check the document names, on this version', () => {
    expect(criterionVerdict([entry({ source: 'person' })], null)).toMatchObject({ status: 'proven', source: 'person' });
    expect(criterionVerdict([], ciProof('success'))).toMatchObject({ status: 'proven', source: 'ci' });
    expect(criterionVerdict([], ciProof('success', false))).toMatchObject({ status: 'not_checked' });
    expect(criterionVerdict([], ciProof('pending'))).toMatchObject({ status: 'not_checked' });
  });

  it('lets a failure win until a person decides after it', () => {
    expect(criterionVerdict([entry({ status: 'failed' })], ciProof('success'))).toMatchObject({ status: 'failed', source: 'agent' });
    expect(criterionVerdict([entry({ source: 'person' }), entry({ status: 'failed', createdAt: later })], null)).toMatchObject({ status: 'failed', source: 'agent' });
    expect(criterionVerdict([entry({ status: 'failed' }), entry({ source: 'person', createdAt: later })], null)).toMatchObject({ status: 'proven', source: 'person' });
    expect(criterionVerdict([entry({ source: 'person', createdAt: later })], ciProof('failure'))).toMatchObject({ status: 'failed', source: 'ci' });
  });
});

const browserCheck = (over: Partial<EvidenceBrowserCheck> = {}): EvidenceBrowserCheck => ({
  id: crypto.randomUUID(),
  phase: 'after',
  viewport: 'desktop',
  recording: null,
  reason: null,
  detail: null,
  browser: 'Test 1.0',
  commitSha: null,
  uncommitted: null,
  page: { address: '/', title: '', consoleErrors: [], failedRequests: [], stepError: null },
  screenshots: [{ fileId: 'f', name: 'end', address: '/', width: 1, height: 1, url: '/api/f' }],
  authorName: 'QA',
  agentRunId: 'r',
  outdated: false,
  createdAt: '2026-12-28T10:00:00.000Z',
  ...over,
});
const impossible = browserCheck({ reason: 'no_browser', page: null, screenshots: [] });

describe('browser checks and the status of a criterion', () => {
  const claimed = [entry({ proofs: [] })];
  it('count as the proof of a claim, never as more', () => {
    expect(criterionVerdict(claimed, null, [browserCheck()])).toEqual({ status: 'claimed', source: 'agent', outdated: false });
    expect(criterionVerdict([], null, [browserCheck()])).toMatchObject({ status: 'not_checked' });
  });
  it('do not count when a step failed, before the change or on an earlier version', () => {
    const failedStep = browserCheck({ page: { ...browserCheck().page!, stepError: { step: 2, message: 'no button' } } });
    for (const check of [failedStep, browserCheck({ phase: 'before' }), browserCheck({ outdated: true })]) expect(criterionVerdict(claimed, null, [check])).toMatchObject({ status: 'not_checked' });
  });
  it('make a criterion not checked when the browser was impossible, whatever the agent says', () => {
    expect(criterionVerdict([entry({})], null, [impossible])).toMatchObject({ status: 'not_checked', source: 'agent' });
    expect(criterionVerdict([entry({})], null, [impossible, browserCheck({ viewport: 'phone' })])).toMatchObject({ status: 'claimed' });
    expect(criterionVerdict([entry({ status: 'failed' })], null, [impossible])).toMatchObject({ status: 'failed' });
    expect(criterionVerdict([entry({ source: 'person' })], null, [impossible])).toMatchObject({ status: 'proven', source: 'person' });
  });
});

describe('CI checks as proof', () => {
  const result = (over: Partial<CiChecksResult> = {}): CiChecksResult => ({
    configured: true,
    repo: 'a/b',
    ref: 'c',
    treeSha: 't1',
    checks: [{ name: 'Build', state: 'success', url: 'javascript:1' }],
    ...over,
  });
  it('counts a check only on the files of the current result version', () => {
    expect(evidenceCiOf(result(), { treeSha: 't1' }).proof('build')).toEqual({ kind: 'ci', check: 'Build', state: 'success', url: null, sameVersion: true });
    expect(evidenceCiOf(result(), { treeSha: 't2' }).proof('build').sameVersion).toBe(false);
    expect(evidenceCiOf(result(), null).proof('build').sameVersion).toBe(false);
    expect(evidenceCiOf(result({ treeSha: null }), { treeSha: 't1' }).proof('build').sameVersion).toBe(false);
    expect(evidenceCiOf(result(), { treeSha: 't1' }).proof('lint')).toMatchObject({ state: 'unknown', sameVersion: false });
    expect(evidenceCiOf(result({ error: 'GitHub responded 500', checks: [] }), null).summary).toEqual({ state: 'error', error: 'GitHub responded 500' });
  });
});

describe('the evidence setting', () => {
  const graph = (gate: object, agent: object = {}): WorkflowGraph => ({
    nodes: [
      { id: 's', kind: 'start', label: 's', position: { x: 0, y: 0 }, config: {} },
      { id: 'qa', kind: 'agent', label: 'QA', position: { x: 0, y: 0 }, config: { agentSlug: 'qa', instruction: 'x', ...agent } },
      { id: 'g', kind: 'approval', label: 'Gate', position: { x: 0, y: 0 }, config: { approvers: 'starter', criteria: 'x', ...gate } },
      { id: 'e', kind: 'end', label: 'e', position: { x: 0, y: 0 }, config: {} },
    ],
    edges: [
      { id: '1', source: 's', target: 'qa' },
      { id: '2', source: 'qa', target: 'g' },
      { id: '3', source: 'g', target: 'e' },
    ],
  });
  it('must name one document for the whole workflow', () => {
    const errors = (g: WorkflowGraph) => validateGraph(g).filter((i) => i.level === 'error');
    expect(errors(graph({ evidence: { criteria: 'prd' } }, { evidence: { criteria: 'prd' } }))).toEqual([]);
    expect(errors(graph({ evidence: true }))).toHaveLength(1);
    expect(errors(graph({ evidence: { criteria: 'other' } }, { evidence: { criteria: 'prd' } }))).toHaveLength(1);
  });
  it('is part of the gate settings that a change must show', () => {
    expect(approvalChanges(graph({ evidence: { criteria: 'prd' } }), graph({}))).toMatchObject([{ nodeId: 'g', fields: ['evidence'] }]);
  });
});

describe('a command run by the device', () => {
  const ran = (over: Partial<EvidenceCommandCheck> = {}): EvidenceCommandCheck => ({
    name: 'tests',
    command: 'npm test',
    state: 'finished',
    reason: null,
    detail: null,
    exitCode: 0,
    output: null,
    commitSha: 'c1',
    version: 1,
    attempt: 1,
    outdated: false,
    startedByName: 'Ola',
    finishedAt: '2026-12-28T10:30:00.000Z',
    ...over,
  });
  const verdict = (entries: EvidenceEntry[], check: EvidenceCommandCheck, ci: Parameters<typeof criterionVerdict>[1] = null) => criterionVerdict(entries, ci, [], check);

  it('passes with its own word, below a person and CI, and above the word of the agent', () => {
    expect(verdict([], ran())).toEqual({ status: 'passed', source: 'device', outdated: false });
    expect(verdict([entry({})], ran())).toMatchObject({ status: 'passed', source: 'device' });
    expect(verdict([], ran(), ciProof('success'))).toMatchObject({ status: 'proven', source: 'ci' });
    expect(verdict([entry({ source: 'person' })], ran())).toMatchObject({ status: 'proven', source: 'person' });
  });

  it('a failure wins over the claim of the agent and CI until a person decides after it', () => {
    const failed = ran({ exitCode: 1 });
    expect(verdict([entry({ createdAt: later })], failed, ciProof('success'))).toMatchObject({ status: 'failed', source: 'device' });
    expect(verdict([entry({ source: 'person' })], failed)).toMatchObject({ status: 'failed', source: 'device' });
    expect(verdict([entry({ source: 'person', createdAt: later })], failed)).toMatchObject({ status: 'proven', source: 'person' });
    expect(verdict([entry({ status: 'failed' })], ran())).toMatchObject({ status: 'failed', source: 'agent' });
  });

  it('counts for nothing while it runs, when it could not run, or for another version', () => {
    for (const over of [{ state: 'running', exitCode: null }, { reason: 'timed_out', exitCode: null }, { outdated: true }, { outdated: true, exitCode: 1 }] as const)
      expect(verdict([], ran(over)), JSON.stringify(over)).toMatchObject({ status: 'not_checked' });
  });
});
