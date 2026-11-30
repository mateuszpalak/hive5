import { describe, expect, it } from 'vitest';
import { ciCheckApplies, parseCiCheckRef, type Id, type OrgRole } from '@hive/contracts';
import {
  approvalsWord,
  cardSummary,
  cleanRuleSet,
  evaluateGate,
  excludedAuthors,
  gateDeciders,
  mergeRuleLevels,
  parseCriteriaChecklist,
  waitingFor,
  workflowRulesFromConfig,
  type GateEvalInput,
} from './gate-rules.ts';
import { extraDeciders, pullRequestOfTask, resolveCiTarget, runProvenance } from './gates.ts';
import { agentStepAuthority } from './executors.ts';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const O = '00000000-0000-4000-8000-00000000000f';
const AGENT = '00000000-0000-4000-8000-0000000000a1';

const roles = new Map<Id, OrgRole>([
  [A, 'member'],
  [B, 'member'],
  [C, 'admin'],
  [O, 'owner'],
]);
const names = new Map<Id, string>([
  [A, 'Ala'],
  [B, 'Bob'],
  [C, 'Cezary'],
  [O, 'Ola'],
]);

function input(over: Partial<GateEvalInput> = {}): GateEvalInput {
  return {
    approverIds: [A, B],
    mode: 'any',
    minApprovals: null,
    requiredArtifacts: [],
    levels: { org: null, project: null, workflow: {} },
    checklist: [],
    decisions: [],
    agentOpinions: [],
    authors: [],
    roles,
    names,
    artifacts: new Set(),
    ci: null,
    hasCiTarget: false,
    now: '2026-11-26T10:00:00.000Z',
    ...over,
  };
}

const approve = (userId: Id, at = '2026-11-26T09:00:00.000Z') => ({ userId, decision: 'approve' as const, comment: null, at });
const byId = (card: ReturnType<typeof evaluateGate>, id: string) => card.requirements.find((r) => r.id === id);

describe('gate rules card (PLAN §15.1 p.12)', () => {
  it('passes with one approver approval and shows the agent rule for transparency', () => {
    const pending = evaluateGate(input());
    expect(pending.satisfied).toBe(false);
    expect(pending.requirements.map((r) => r.id)).toEqual(['no_agent_substitute', 'approvers']);
    expect(byId(pending, 'no_agent_substitute')).toMatchObject({ state: 'met', source: 'org' });
    const card = evaluateGate(input({ decisions: [approve(A)] }));
    expect(card.satisfied).toBe(true);
    expect(card.countedApproverIds).toEqual([A]);
  });

  it('an agent approval never satisfies a human approval (p.3a)', () => {
    const card = evaluateGate(input({ agentOpinions: [{ agentId: AGENT, agentName: 'Reviewer', ownerId: A, decision: 'approve', comment: null, at: '2026-11-26T09:00:00.000Z' }] }));
    expect(card.satisfied).toBe(false);
    expect(byId(card, 'approvers')!.state).toBe('pending');
    const rule = byId(card, 'no_agent_substitute')!;
    expect(rule.state).toBe('pending');
    expect(rule.detail).toContain('Reviewer (w imieniu: Ala)');
    expect(rule.detail).toContain('nie liczy się jako akceptacja człowieka');
  });

  it('independent review excludes the run initiator and the task assignee — also via their agents', () => {
    const levels = { org: { independentReview: true }, project: null, workflow: {} };
    const authors = [
      { userId: A, reason: 'starter' as const },
      { userId: B, reason: 'assignee' as const, viaAgentName: 'Implementer' },
    ];
    const own = evaluateGate(
      input({
        approverIds: [A, B, O],
        levels,
        authors,
        decisions: [approve(A)],
        agentOpinions: [{ agentId: AGENT, agentName: 'Reviewer', ownerId: B, decision: 'approve', comment: null, at: '2026-11-26T09:00:00.000Z' }],
      }),
    );
    expect(own.satisfied).toBe(false);
    expect(own.countedApproverIds).toEqual([]);
    const rule = byId(own, 'independent_review')!;
    expect(rule).toMatchObject({ state: 'pending', source: 'org' });
    expect(rule.detail).toContain('Ala (uruchomił(a) przebieg)');
    expect(rule.detail).toContain('Bob (przez agenta Implementer)');
    expect(rule.detail).toContain('pominięto akceptację: Ala');
    expect(rule.detail).toContain('agent Reviewer działa w imieniu autora');
    expect(excludedAuthors({ levels, authors })).toEqual(new Set([A, B]));
    const independent = evaluateGate(input({ approverIds: [A, B, O], levels, authors, decisions: [approve(A), approve(O)] }));
    expect(independent.satisfied).toBe(true);
    expect(independent.countedApproverIds).toEqual([O]);
  });

  it('explains when only authors are approvers', () => {
    const card = evaluateGate(input({ approverIds: [A], levels: { org: null, project: null, workflow: { independentReview: true } }, authors: [{ userId: A, reason: 'starter' }] }));
    expect(byId(card, 'approvers')!.detail).toContain('autor pracy (Ala) nie może zatwierdzić — potrzebny administrator');
    expect(byId(card, 'independent_review')!.source).toBe('workflow');
  });

  it('merges levels: strictest minimum, unions, most general source', () => {
    const rules = mergeRuleLevels(
      {
        org: { minApprovals: 2, requiredChecks: ['build'], requiredRoles: ['admin'] },
        project: { minApprovals: 3, requiredChecks: ['build', 'lint'], requiredUserIds: [B] },
        workflow: { requiredChecks: ['e2e'], requiredRoles: ['admin'], minApprovals: 9 },
      },
      ['plan'],
    );
    expect(rules.minApprovals).toEqual({ value: 3, source: 'project' });
    expect(rules.checks).toEqual([
      { value: 'build', source: 'org' },
      { value: 'lint', source: 'project' },
      { value: 'e2e', source: 'workflow' },
    ]);
    expect(rules.roles).toEqual([{ value: 'admin', source: 'org' }]);
    expect(rules.users).toEqual([{ value: B, source: 'project' }]);
    expect(rules.artifacts).toEqual([{ value: 'plan', source: 'workflow' }]);
    expect(rules.independentReview).toBeNull();
  });

  it('min approvals, roles and required people', () => {
    const levels = { org: { minApprovals: 2, requiredRoles: ['admin' as OrgRole] }, project: { requiredUserIds: [B] }, workflow: {} };
    let card = evaluateGate(input({ approverIds: [A, B, C], levels, decisions: [approve(A)] }));
    expect(byId(card, 'min_approvals')).toMatchObject({ state: 'pending', detail: '1 z 2 · Ala', label: 'Co najmniej 2 akceptacje ludzi' });
    expect(byId(card, 'role:admin')).toMatchObject({ state: 'pending', source: 'org', label: 'Akceptacja administratora' });
    expect(byId(card, `user:${B}`)).toMatchObject({ state: 'pending', source: 'project', label: 'Akceptacja: Bob', detail: 'Czeka na: Bob' });
    expect(waitingFor(card)).toEqual(['Co najmniej 2 akceptacje ludzi', 'Akceptacja administratora', 'Akceptacja: Bob']);
    card = evaluateGate(input({ approverIds: [A, B, C], levels, decisions: [approve(A), approve(B), approve(C)] }));
    expect(card.satisfied).toBe(true);
    expect(cardSummary(card)).toEqual({ met: card.requirements.length, total: card.requirements.length });
  });

  it('a later rejection by the same person withdraws the approval', () => {
    const card = evaluateGate(input({ decisions: [approve(A, '2026-11-26T09:00:00.000Z'), { userId: A, decision: 'reject', comment: 'nie', at: '2026-11-26T09:10:00.000Z' }] }));
    expect(card.countedApproverIds).toEqual([]);
  });

  it("'all' mode and admin override", () => {
    const all = evaluateGate(input({ mode: 'all', decisions: [approve(A)] }));
    expect(byId(all, 'approvers')).toMatchObject({ state: 'pending', label: 'Akceptacja wszystkich wyznaczonych osób (2)' });
    expect(byId(all, 'approvers')!.detail).toMatch(/^1 z 2/);
    const override = evaluateGate(input({ mode: 'all', decisions: [approve(C)] }));
    expect(byId(override, 'approvers')).toMatchObject({ state: 'met', detail: 'Zatwierdzone przez administratora: Cezary' });
  });

  it('CI checks: states and when org rules apply', () => {
    const levels = { org: { requiredChecks: ['build'] }, project: null, workflow: { requiredChecks: ['e2e'] } };
    const noTarget = evaluateGate(input({ levels, decisions: [approve(A)] }));
    // without a trusted commit / PR an org-level check stays pending (it is not dropped)…
    expect(noTarget.requirements.filter((r) => r.kind === 'ci_check').map((r) => r.id)).toEqual(['ci:build', 'ci:e2e']);
    expect(byId(noTarget, 'ci:build')).toMatchObject({ state: 'pending', source: 'org' });
    expect(byId(noTarget, 'ci:build')!.detail).toContain('Brak commita lub pull requesta');
    expect(byId(noTarget, 'ci:e2e')).toMatchObject({ state: 'pending', detail: 'Sprawdzam stan CI…' });
    expect(noTarget.satisfied).toBe(false);
    // …until an admin's approval waives it
    const waived = evaluateGate(input({ levels, decisions: [approve(A), approve(C)] }));
    expect(byId(waived, 'ci:build')).toMatchObject({ state: 'met' });
    expect(byId(waived, 'ci:build')!.detail).toContain('uchylił administrator: Cezary');
    const ci = {
      configured: true,
      repo: 'acme/app',
      ref: 'abcdef1234',
      checks: [
        { name: 'Build', state: 'success' as const },
        { name: 'e2e', state: 'failure' as const },
      ],
    };
    const card = evaluateGate(input({ levels, decisions: [approve(A)], ci, hasCiTarget: true }));
    expect(byId(card, 'ci:build')).toMatchObject({ state: 'met', source: 'org', detail: 'Zakończony sukcesem (acme/app@abcdef1)' });
    expect(byId(card, 'ci:e2e')).toMatchObject({ state: 'failed', source: 'workflow' });
    expect(card.satisfied).toBe(false);
    const missing = evaluateGate(input({ levels, ci: { ...ci, checks: [] }, hasCiTarget: true }));
    expect(byId(missing, 'ci:build')!.detail).toContain('nie został jeszcze zgłoszony');
    const off = evaluateGate(input({ levels, ci: { configured: false, repo: null, ref: null, checks: [] }, hasCiTarget: true }));
    expect(byId(off, 'ci:build')!.detail).toContain('Integracja GitHub nie jest skonfigurowana');
  });

  it('PLQ-457: a check@repo rule applies only to gates of that repository', () => {
    expect(parseCiCheckRef('build')).toEqual({ name: 'build', repo: null });
    expect(parseCiCheckRef(' test@payments ')).toEqual({ name: 'test', repo: 'payments' });
    expect(parseCiCheckRef('CI / e2e@acme/web')).toEqual({ name: 'CI / e2e', repo: 'acme/web' });
    // not a repository reference after the last @: the whole text is the check name
    expect(parseCiCheckRef('deploy@')).toEqual({ name: 'deploy@', repo: null });
    expect(parseCiCheckRef('@payments')).toEqual({ name: '@payments', repo: null });
    expect(parseCiCheckRef('lint@Not Repo')).toEqual({ name: 'lint@Not Repo', repo: null });
    expect(ciCheckApplies({ name: 'x', repo: 'payments' }, null)).toBe(true);

    const levels = { org: { requiredChecks: ['build'] }, project: { requiredChecks: ['test@payments', 'e2e@acme/web'] }, workflow: {} };
    const ci = {
      configured: true,
      repo: 'acme/payments',
      ref: 'abcdef123',
      checks: [
        { name: 'build', state: 'success' as const },
        { name: 'test', state: 'failure' as const },
      ],
    };
    const payments = { name: 'payments', aliases: ['acme/payments', 'payments', 'r-pay'] };
    const card = evaluateGate(input({ levels, ci, hasCiTarget: true, ciRepo: payments }));
    expect(card.requirements.filter((r) => r.kind === 'ci_check').map((r) => r.id)).toEqual(['ci:build', 'ci:test@payments']);
    expect(byId(card, 'ci:test@payments')).toMatchObject({ label: 'Check CI: test (payments)', state: 'failed', source: 'project' });
    // the same rules on a gate of acme/web: only the web check and the general one
    const web = evaluateGate(
      input({
        levels,
        ci: {
          ...ci,
          repo: 'acme/web',
          checks: [
            { name: 'e2e', state: 'success' },
            { name: 'build', state: 'success' },
          ],
        },
        hasCiTarget: true,
        ciRepo: { name: 'web', aliases: ['acme/web', 'web'] },
      }),
    );
    expect(web.requirements.filter((r) => r.kind === 'ci_check').map((r) => [r.id, r.state])).toEqual([
      ['ci:build', 'met'],
      ['ci:e2e@acme/web', 'met'],
    ]);
    // the repository is unknown: no rule is dropped
    const unknown = evaluateGate(input({ levels }));
    expect(unknown.requirements.filter((r) => r.kind === 'ci_check')).toHaveLength(3);
    // no CI target but the task's repository is known: other repositories' rules are left out
    const noTarget = evaluateGate(input({ levels, ciRepo: payments }));
    expect(noTarget.requirements.filter((r) => r.kind === 'ci_check').map((r) => [r.id, r.state])).toEqual([
      ['ci:build', 'pending'],
      ['ci:test@payments', 'pending'],
    ]);
    // a check named `node@20` from before PLQ-457 (no repository "20") stays a plain check name
    const legacy = evaluateGate(
      input({
        levels: { org: { requiredChecks: ['node@20', 'test@payments'] }, project: {}, workflow: {} },
        ci: { ...ci, checks: [{ name: 'node@20', state: 'success' }] },
        hasCiTarget: true,
        ciRepo: { name: 'web', aliases: ['acme/web', 'web'] },
        knownCiRepos: ['payments', 'acme/payments', 'web', 'acme/web'],
      }),
    );
    expect(legacy.requirements.filter((r) => r.kind === 'ci_check').map((r) => [r.id, r.label, r.state])).toEqual([['ci:node@20', 'Check CI: node@20', 'met']]);
  });

  it('criteria checklist and artifacts', () => {
    const checklist = parseCriteriaChecklist('Sprawdź:\n- Testy przechodzą\n2. [x] Dokumentacja\n* [ ] Changelog\nzwykły tekst');
    expect(checklist.map((c) => [c.id, c.label])).toEqual([
      ['c1', 'Testy przechodzą'],
      ['c2', 'Dokumentacja'],
      ['c3', 'Changelog'],
    ]);
    expect(parseCriteriaChecklist('Review i testy bez uwag.')).toEqual([]);
    const card = evaluateGate(
      input({ checklist: [{ ...checklist[0]!, checkedBy: A, checkedAt: 'x' }, checklist[1]!], requiredArtifacts: ['plan'], artifacts: new Set(['plan']), decisions: [approve(A)] }),
    );
    expect(byId(card, 'criteria:c1')).toMatchObject({ state: 'met', detail: 'Potwierdził(a): Ala' });
    expect(byId(card, 'criteria:c2')!.state).toBe('pending');
    expect(byId(card, 'artifact:plan')!.state).toBe('met');
    expect(card.satisfied).toBe(false);
  });

  it('deciders: approvers, required people, role holders and admins', () => {
    const levels = { org: null, project: { requiredUserIds: [B] }, workflow: { requiredRoles: ['owner' as OrgRole] } };
    expect(gateDeciders({ approverIds: [A], levels, roles })).toEqual(new Set([A, B, C, O]));
    expect(extraDeciders([A], levels, roles).sort()).toEqual([B, O].sort());
    expect(extraDeciders([A], { org: null, project: null, workflow: {} }, roles)).toEqual([]);
  });

  it('parses rule sets and node config', () => {
    expect(cleanRuleSet({ minApprovals: 2, requiredChecks: [' build ', 'build', ''], requiredRoles: [] })).toEqual({ minApprovals: 2, requiredChecks: ['build'] });
    expect(cleanRuleSet({ unknown: 1 })).toEqual({});
    expect(workflowRulesFromConfig({ requiredRoles: ['admin', 'boss'], requiredChecks: 'build, lint', independentReview: true, requiredUsers: [A, 'x'] })).toEqual({
      requiredRoles: ['admin'],
      requiredChecks: ['build', 'lint'],
      requiredUserIds: [A],
      independentReview: true,
    });
    expect([1, 2, 4, 5, 12, 22, 25].map(approvalsWord)).toEqual(['akceptacja', 'akceptacje', 'akceptacje', 'akceptacji', 'akceptacji', 'akceptacje', 'akceptacji']);
  });

  it('resolves the CI target from config or a trusted target, never from free-form context', () => {
    expect(resolveCiTarget({}, { trigger: { repo: 'acme/app', pr: { number: 7, headSha: 'abc' } } }, { triggerOnly: true })).toEqual({ repo: 'acme/app', ref: 'abc', pullNumber: 7 });
    expect(resolveCiTarget({}, { trigger: { pull_request: { number: 3, head: { sha: 'def' } }, repository: { full_name: 'a/b' } } }, { triggerOnly: true })).toEqual({
      repo: 'a/b',
      ref: 'def',
      pullNumber: 3,
    });
    expect(resolveCiTarget({ ciRepo: 'x/y', ciRef: 'main' }, {})).toEqual({ repo: 'x/y', ref: 'main', pullNumber: null });
    expect(resolveCiTarget({}, { task: { title: 'x' } })).toBeNull();
    // what a starter posts is ignored
    expect(resolveCiTarget({}, { repo: 'acme/app', sha: 'green', trigger: { pr: { number: 9, headSha: 'green' } }, inputs: { sha: 'green' } })).toBeNull();
    // the target the engine stored at start is used
    expect(resolveCiTarget({}, { ciTarget: { repo: 'acme/app', ref: null, pullNumber: 4 } })).toEqual({ repo: 'acme/app', ref: null, pullNumber: 4 });
    // PLQ-457: the project repository of a webhook payload / stored target is kept
    expect(resolveCiTarget({}, { trigger: { repo: 'acme/app', repoId: 'r1', pr: { number: 7, headSha: 'abc' } } }, { triggerOnly: true })).toEqual({
      repo: 'acme/app',
      ref: 'abc',
      pullNumber: 7,
      repoId: 'r1',
    });
    expect(resolveCiTarget({}, { ciTarget: { repo: 'acme/app', ref: 'abc', pullNumber: null, repoId: 'r1' } })).toEqual({ repo: 'acme/app', ref: 'abc', pullNumber: null, repoId: 'r1' });
    // a node's own ciRepo replaces the stored repository, and its repoId with it
    expect(resolveCiTarget({ ciRepo: 'x/y' }, { ciTarget: { repo: 'acme/app', ref: 'abc', pullNumber: null, repoId: 'r1' } })).toEqual({ repo: 'x/y', ref: 'abc', pullNumber: null });
    expect(pullRequestOfTask({ source: { kind: 'github', url: 'https://github.com/acme/app/pull/12' } as never })).toEqual({
      repo: 'acme/app',
      number: 12,
      url: 'https://github.com/acme/app/pull/12',
    });
    expect(pullRequestOfTask({ source: { kind: 'github', url: 'https://github.com/acme/app/issues/12' } as never })).toBeNull();
  });
});

describe('run provenance (PLAN §15.1 p.3b)', () => {
  it('derives provenance from the starter', () => {
    expect(runProvenance({ startedBy: { kind: 'user', id: A } }, A)).toEqual({ kind: 'user', actorId: A, onBehalfOfOwner: true });
    expect(runProvenance({ startedBy: { kind: 'agent', id: AGENT } }, A)).toEqual({ kind: 'agent', actorId: AGENT, onBehalfOfOwner: false });
    expect(runProvenance({ startedBy: { kind: 'system' } }, A)).toEqual({ kind: 'event', sourceId: 'system', onBehalfOfOwner: false });
  });

  it('never trusts a caller-supplied owner authority for webhooks and events', () => {
    expect(runProvenance({ startedBy: { kind: 'user', id: A }, provenance: { kind: 'webhook', sourceId: 'github:pull_request.opened', onBehalfOfOwner: true } }, A)).toEqual({
      kind: 'webhook',
      sourceId: 'github:pull_request.opened',
      onBehalfOfOwner: false,
    });
    expect(runProvenance({ startedBy: { kind: 'user', id: A }, provenance: { kind: 'schedule', sourceId: 's', onBehalfOfOwner: true } }, A).onBehalfOfOwner).toBe(true);
    // a third person's manual run is not on behalf of the owner
    expect(runProvenance({ startedBy: { kind: 'user', id: A }, provenance: { kind: 'user', actorId: B, onBehalfOfOwner: true } }, A).onBehalfOfOwner).toBe(false);
  });

  it('agent steps inherit the authority of the run', () => {
    expect(agentStepAuthority({ id: 'r1', provenance: null })).toEqual({ kind: 'workflow', sourceId: 'r1', onBehalfOfOwner: true });
    expect(agentStepAuthority({ id: 'r1', provenance: { kind: 'webhook', onBehalfOfOwner: false } }).onBehalfOfOwner).toBe(false);
  });
});
