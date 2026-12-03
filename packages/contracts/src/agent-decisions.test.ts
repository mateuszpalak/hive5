import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FLOW_BUDGET,
  FLOW_BUDGET_BOUNDS,
  agentDecisionCheckpointSchema,
  agentDecisionInputSchema,
  agentDecisionSchema,
  canEnableDecideAndReport,
  chosenOption,
  flowBudgetSchema,
  isUnreviewedDecision,
  longFlowSettingsSchema,
  type AgentDecisionInput,
} from './agent-decisions.ts';

const input = (over: Partial<AgentDecisionInput> = {}): AgentDecisionInput => ({
  source: 'request_decision',
  question: 'Which approach?',
  options: [
    { key: 'A', label: 'Small patch', recommended: true },
    { key: 'B', label: 'Rewrite' },
  ],
  chosenKey: 'A',
  reason: 'Smaller risk',
  ...over,
});

describe('flow budget (D57)', () => {
  it('defaults are the owner decision: 20 decisions, 50 runs, 60 % of the window, 24 h', () => {
    expect(DEFAULT_FLOW_BUDGET).toEqual({ maxUnreviewedDecisions: 20, maxRuns: 50, maxWindowSharePercent: 60, maxDurationHours: 24 });
    expect(flowBudgetSchema.parse(DEFAULT_FLOW_BUDGET)).toEqual(DEFAULT_FLOW_BUDGET);
  });

  it('is complete, integer and bounded (at most 7 days)', () => {
    expect(FLOW_BUDGET_BOUNDS.maxDurationHours.max).toBe(168);
    expect(flowBudgetSchema.safeParse({ ...DEFAULT_FLOW_BUDGET, maxDurationHours: 169 }).success).toBe(false);
    expect(flowBudgetSchema.safeParse({ ...DEFAULT_FLOW_BUDGET, maxRuns: 0 }).success).toBe(false);
    expect(flowBudgetSchema.safeParse({ ...DEFAULT_FLOW_BUDGET, maxUnreviewedDecisions: 1.5 }).success).toBe(false);
    expect(flowBudgetSchema.safeParse({ maxRuns: 50 }).success).toBe(false);
    expect(flowBudgetSchema.safeParse({ ...DEFAULT_FLOW_BUDGET, extra: 1 }).success).toBe(false);
  });
});

describe('long-flow settings', () => {
  it('ask needs nothing else; decide_and_report needs a budget and an explicit plan-first answer; tool approvals wait by default', () => {
    expect(longFlowSettingsSchema.parse({ mode: 'ask' })).toEqual({ mode: 'ask' });
    expect(longFlowSettingsSchema.safeParse({ mode: 'ask', budget: DEFAULT_FLOW_BUDGET }).success).toBe(false);
    expect(longFlowSettingsSchema.safeParse({ mode: 'decide_and_report', planFirstAtStart: false }).success).toBe(false);
    expect(longFlowSettingsSchema.safeParse({ mode: 'decide_and_report', budget: DEFAULT_FLOW_BUDGET }).success).toBe(false);
    expect(longFlowSettingsSchema.parse({ mode: 'decide_and_report', budget: DEFAULT_FLOW_BUDGET, planFirstAtStart: true })).toEqual({
      mode: 'decide_and_report',
      budget: DEFAULT_FLOW_BUDGET,
      planFirstAtStart: true,
      toolApprovalPolicy: 'wait',
      // PLQ-561 PR 7: "Resume after reset" chosen up front, off by default
      resumeAfterReset: false,
    });
    expect(longFlowSettingsSchema.safeParse({ mode: 'decide_and_report', budget: DEFAULT_FLOW_BUDGET, planFirstAtStart: false, toolApprovalPolicy: 'approve' }).success).toBe(false);
    expect(longFlowSettingsSchema.safeParse({ mode: 'auto' }).success).toBe(false);
  });
});

describe('who may switch it on', () => {
  const base = { enabledBy: 'u1', payerId: 'u1', role: 'member' as const };
  it('the payer or an admin, in an app session', () => {
    expect(canEnableDecideAndReport({ ...base, via: 'app' })).toEqual({ ok: true });
    expect(canEnableDecideAndReport({ ...base, payerId: 'u2', via: 'app' })).toEqual({ ok: false, reason: 'not_payer_or_admin' });
    expect(canEnableDecideAndReport({ ...base, payerId: 'u2', role: 'admin', via: 'app' })).toEqual({ ok: true });
    expect(canEnableDecideAndReport({ ...base, payerId: 'u2', role: 'owner', via: 'app' })).toEqual({ ok: true });
    expect(canEnableDecideAndReport({ ...base, role: null, via: 'app' })).toEqual({ ok: false, reason: 'not_payer_or_admin' });
  });
  it('never an API token or an agent, not even the payer or an admin', () => {
    expect(canEnableDecideAndReport({ ...base, via: 'api' })).toEqual({ ok: false, reason: 'api_token' });
    expect(canEnableDecideAndReport({ ...base, role: 'owner', via: 'agent' })).toEqual({ ok: false, reason: 'agent' });
  });
});

describe('agent decision input', () => {
  it('accepts a consistent decision and fills defaults', () => {
    const d = agentDecisionInputSchema.parse(input());
    expect(d.impact).toBe('reversible');
    expect(d.checkpoint).toEqual({});
  });

  it('needs exactly one recommended option, which is the chosen one', () => {
    expect(agentDecisionInputSchema.safeParse(input({ chosenKey: 'B' })).success).toBe(false);
    expect(agentDecisionInputSchema.safeParse(input({ chosenKey: 'C' })).success).toBe(false);
    expect(
      agentDecisionInputSchema.safeParse(
        input({
          options: [
            { key: 'A', label: 'a' },
            { key: 'B', label: 'b' },
          ],
        }),
      ).success,
    ).toBe(false);
    expect(
      agentDecisionInputSchema.safeParse(
        input({
          options: [
            { key: 'A', label: 'a', recommended: true },
            { key: 'B', label: 'b', recommended: true },
          ],
        }),
      ).success,
    ).toBe(false);
    expect(
      agentDecisionInputSchema.safeParse(
        input({
          options: [
            { key: 'A', label: 'a', recommended: true },
            { key: 'A', label: 'b' },
          ],
        }),
      ).success,
    ).toBe(false);
  });

  it('is bounded: 2-6 options, reason 1-2000 characters, no unknown keys', () => {
    expect(agentDecisionInputSchema.safeParse(input({ options: [{ key: 'A', label: 'only', recommended: true }] })).success).toBe(false);
    expect(agentDecisionInputSchema.safeParse(input({ reason: '   ' })).success).toBe(false);
    expect(agentDecisionInputSchema.safeParse(input({ reason: 'x'.repeat(2000) })).success).toBe(true);
    expect(agentDecisionInputSchema.safeParse(input({ reason: 'x'.repeat(2001) })).success).toBe(false);
    expect(agentDecisionInputSchema.safeParse({ ...input(), approve: true }).success).toBe(false);
  });

  it('a workflow node decision names its node', () => {
    expect(agentDecisionInputSchema.safeParse(input({ source: 'workflow_node' })).success).toBe(false);
    expect(agentDecisionInputSchema.safeParse(input({ source: 'workflow_node', workflowNodeId: 'pick-db' })).success).toBe(true);
  });

  it('a checkpoint ref is a hidden decision ref', () => {
    expect(agentDecisionCheckpointSchema.safeParse({ worktreeRef: 'refs/hive/decisions/0b6f' }).success).toBe(true);
    expect(agentDecisionCheckpointSchema.safeParse({ worktreeRef: 'refs/heads/main' }).success).toBe(false);
    expect(agentDecisionCheckpointSchema.safeParse({ worktreeRef: 'refs/hive/decisions/../heads/main' }).success).toBe(false);
    expect(agentDecisionCheckpointSchema.safeParse({ turn: -1 }).success).toBe(false);
  });
});

describe('agent decision record', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const record = {
    id,
    orgId: id,
    runId: id,
    agentId: id,
    agentName: 'Coder',
    flowId: id,
    workflowRunId: null,
    workflowNodeId: null,
    channelId: null,
    conversationId: null,
    principalId: id,
    payerId: id,
    source: 'ask_choices',
    question: 'Which?',
    options: input().options,
    chosenKey: 'A',
    reason: 'because',
    context: null,
    impact: 'reversible',
    checkpoint: {},
    status: 'decided',
    change: null,
    revisionRunId: null,
    revisionWorkflowRunId: null,
    supersedes: null,
    createdAt: '2026-12-03T10:00:00.000Z',
    updatedAt: '2026-12-03T10:00:00.000Z',
  } as const;

  it('parses, and helpers read it', () => {
    const d = agentDecisionSchema.parse(record);
    expect(chosenOption(d)?.label).toBe('Small patch');
    expect(isUnreviewedDecision(d.status)).toBe(true);
    expect(isUnreviewedDecision('confirmed')).toBe(false);
    expect(agentDecisionSchema.safeParse({ ...record, status: 'approved' }).success).toBe(false);
  });
});
