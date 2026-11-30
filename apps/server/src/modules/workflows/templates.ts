import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from '@hive/contracts';
import { emptyGraph } from './graph.ts';

/** Built-in starting points for the "new workflow" dialog (marketplace content comes from catalog/workflows). */
export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  graph: WorkflowGraph;
}

const X = 0;
const DY = 130;

function chain(specs: Omit<WorkflowNode, 'position'>[], extraEdges: WorkflowEdge[] = [], branches: Record<string, { x: number; y: number }> = {}): WorkflowGraph {
  const nodes: WorkflowNode[] = [];
  let row = 0;
  for (const s of specs) {
    const pos = branches[s.id] ?? { x: X, y: row++ * DY };
    nodes.push({ ...s, position: pos });
  }
  const linear = specs.filter((s) => !branches[s.id]);
  const edges: WorkflowEdge[] = [];
  for (let i = 0; i < linear.length - 1; i++) {
    const a = linear[i]!;
    const b = linear[i + 1]!;
    edges.push({ id: `e-${a.id}-${b.id}`, source: a.id, target: b.id, ...(a.kind === 'approval' ? { condition: 'approve', label: 'Approved' } : {}) });
  }
  return { nodes, edges: [...edges, ...extraEdges] };
}

const featureDelivery = chain(
  [
    { id: 'start', kind: 'start', label: 'Start', config: {} },
    {
      id: 'requirements',
      kind: 'agent',
      label: 'Requirements (PRD)',
      config: {
        agentSlug: 'product-discovery',
        instruction: 'Prepare a product requirements document (PRD) for the task "{{task.title}}".\n\n{{task.description}}',
        artifact: { name: 'prd', title: 'PRD: {{task.title}}' },
      },
    },
    {
      id: 'gate-requirements',
      kind: 'approval',
      label: 'Requirements approval',
      config: { approvers: 'starter', criteria: 'The requirements are complete, measurable and match the business goal.', requiredArtifacts: ['prd'], onReject: 'route' },
    },
    {
      id: 'plan',
      kind: 'agent',
      label: 'Technical plan',
      config: {
        agentSlug: 'tech-planner',
        instruction: 'Based on the PRD prepare a technical plan (architecture, steps, risks).\n\nPRD:\n{{steps.requirements.result}}',
        artifact: { name: 'plan', title: 'Plan: {{task.title}}' },
      },
    },
    {
      id: 'gate-plan',
      kind: 'approval',
      label: 'Plan approval',
      config: { approvers: 'project_admins', criteria: 'The plan is feasible, has estimated risks and a test plan.', requiredArtifacts: ['plan'], onReject: 'route' },
    },
    {
      id: 'implement',
      kind: 'agent',
      label: 'Implementation',
      config: { agentSlug: 'implementer', instruction: 'Implement the change according to the plan.\n\nPlan:\n{{steps.plan.result}}' },
    },
    {
      id: 'review',
      kind: 'agent',
      label: 'Code review',
      config: {
        agentSlug: 'code-reviewer',
        instruction: 'Do a code review of the implementation of the task "{{task.title}}".\n\n{{steps.implement.result}}',
        artifact: { name: 'review', title: 'Review: {{task.title}}' },
      },
    },
    {
      id: 'tests',
      kind: 'agent',
      label: 'Tests',
      config: {
        agentSlug: 'qa-tester',
        instruction: 'Test the change and describe the test results.\n\n{{steps.implement.result}}',
        artifact: { name: 'test-report', title: 'Test report: {{task.title}}' },
      },
    },
    {
      id: 'gate-release',
      kind: 'approval',
      label: 'Release approval',
      config: { approvers: 'project_admins', criteria: 'Review and tests finished without blocking notes.', requiredArtifacts: ['review', 'test-report'], onReject: 'route' },
    },
    { id: 'deploy', kind: 'human_task', label: 'Deployment', config: { title: 'Deploy: {{task.title}}', instruction: 'Deploy the change to production and confirm it works.', assignee: 'starter' } },
    { id: 'end', kind: 'end', label: 'End', config: {} },
  ],
  [
    { id: 'e-gate-requirements-reject', source: 'gate-requirements', target: 'requirements', condition: 'reject', label: 'Rejected' },
    { id: 'e-gate-plan-reject', source: 'gate-plan', target: 'plan', condition: 'reject', label: 'Rejected' },
    { id: 'e-gate-release-reject', source: 'gate-release', target: 'implement', condition: 'reject', label: 'Rejected' },
  ],
);

const bugfix = chain(
  [
    { id: 'start', kind: 'start', label: 'Start', config: {} },
    {
      id: 'triage',
      kind: 'agent',
      label: 'Root cause analysis',
      config: {
        agentSlug: 'bug-triager',
        instruction: 'Verify the cause of the bug "{{task.title}}" and judge whether it needs a fix. End the answer with the line "DECISION: fix" or "DECISION: close".\n\n{{task.description}}',
        artifact: { name: 'root-cause', title: 'Analysis: {{task.title}}' },
      },
    },
    { id: 'needs-fix', kind: 'condition', label: 'Needs a fix?', config: { expression: 'lower(steps.triage.result) contains "decision: fix"' } },
    { id: 'fix', kind: 'agent', label: 'Fix', config: { agentSlug: 'implementer', instruction: 'Prepare a fix for the bug.\n\nAnalysis:\n{{steps.triage.result}}' } },
    { id: 'review', kind: 'agent', label: 'Code review', config: { agentSlug: 'code-reviewer', instruction: 'Review the fix.\n\n{{steps.fix.result}}' } },
    {
      id: 'gate',
      kind: 'approval',
      label: 'Fix approval',
      config: { approvers: 'project_admins', criteria: 'The fix removes the cause and has a regression test.', requiredArtifacts: ['root-cause'], onReject: 'route' },
    },
    { id: 'end', kind: 'end', label: 'End', config: {} },
    { id: 'close', kind: 'end', label: 'Closed without changes', config: { message: 'The bug needs no fix' } },
  ],
  [
    { id: 'e-gate-reject', source: 'gate', target: 'fix', condition: 'reject', label: 'Rejected' },
    { id: 'e-needs-fix-false', source: 'needs-fix', target: 'close', condition: 'false', label: 'No' },
  ],
  { close: { x: 320, y: 2 * DY + DY } },
);
// the linear chain connects needs-fix → fix unconditionally; make it the "true" branch
for (const e of bugfix.edges) if (e.source === 'needs-fix' && e.target === 'fix') Object.assign(e, { condition: 'true', label: 'Yes' });

const prReview = chain([
  { id: 'start', kind: 'start', label: 'Start', config: {} },
  {
    id: 'review',
    kind: 'agent',
    label: 'Code review',
    config: {
      agentSlug: 'code-reviewer',
      instruction: 'Do a code review of the pull request {{context.repo}}#{{context.number}} ({{context.url}}). Prepare a comment to publish.',
      artifact: { name: 'review', title: 'Review PR #{{context.number}}' },
    },
  },
  {
    id: 'comment',
    kind: 'action',
    label: 'PR comment',
    config: { action: 'github.comment', params: { repo: '{{context.repo}}', number: '{{context.number}}', body: '{{steps.review.result}}' } },
  },
  { id: 'end', kind: 'end', label: 'End', config: {} },
]);

const simpleApproval = chain(
  [
    { id: 'start', kind: 'start', label: 'Start', config: {} },
    {
      id: 'work',
      kind: 'agent',
      label: 'Agent work',
      config: { agentSlug: '', instruction: '{{task.title}}\n\n{{task.description}}', artifact: { name: 'result', title: 'Result: {{task.title}}' } },
    },
    { id: 'gate', kind: 'approval', label: 'Approval', config: { approvers: 'starter', criteria: 'The result meets the expectations.', requiredArtifacts: ['result'], onReject: 'route' } },
    { id: 'end', kind: 'end', label: 'End', config: {} },
  ],
  [{ id: 'e-gate-reject', source: 'gate', target: 'work', condition: 'reject', label: 'Rejected' }],
);

export const TEMPLATES: WorkflowTemplate[] = [
  { id: 'blank', name: 'Empty', description: 'Only Start and End; build your own process.', graph: emptyGraph() },
  { id: 'agent-approval', name: 'Agent + approval', description: 'The agent does the work, a person approves the result or sends it back for a fix.', graph: simpleApproval },
  {
    id: 'feature-delivery',
    name: 'Feature delivery',
    description: 'Requirements → [gate] → plan → [gate] → implementation → review → tests → [gate] → deployment.',
    graph: featureDelivery,
  },
  { id: 'bugfix', name: 'Bugfix from Sentry', description: 'Root cause analysis, a "fix or not" condition, the fix, review and approval.', graph: bugfix },
  { id: 'pr-review', name: 'Code review PR', description: 'Code Reviewer judges the PR and publishes a comment on GitHub.', graph: prReview },
];

export function getTemplate(id: string): WorkflowTemplate | undefined {
  return TEMPLATES.find((t) => t.id === id);
}
