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
    edges.push({ id: `e-${a.id}-${b.id}`, source: a.id, target: b.id, ...(a.kind === 'approval' ? { condition: 'approve', label: 'Zatwierdzono' } : {}) });
  }
  return { nodes, edges: [...edges, ...extraEdges] };
}

const featureDelivery = chain(
  [
    { id: 'start', kind: 'start', label: 'Start', config: {} },
    {
      id: 'requirements',
      kind: 'agent',
      label: 'Wymagania (PRD)',
      config: {
        agentSlug: 'product-discovery',
        instruction: 'Przygotuj dokument wymagań produktowych (PRD) dla zadania „{{task.title}}”.\n\n{{task.description}}',
        artifact: { name: 'prd', title: 'PRD: {{task.title}}' },
      },
    },
    {
      id: 'gate-requirements',
      kind: 'approval',
      label: 'Akceptacja wymagań',
      config: { approvers: 'starter', criteria: 'Wymagania są kompletne, mierzalne i zgodne z celem biznesowym.', requiredArtifacts: ['prd'], onReject: 'route' },
    },
    {
      id: 'plan',
      kind: 'agent',
      label: 'Plan techniczny',
      config: {
        agentSlug: 'tech-planner',
        instruction: 'Na podstawie PRD przygotuj plan techniczny (architektura, kroki, ryzyka).\n\nPRD:\n{{steps.requirements.result}}',
        artifact: { name: 'plan', title: 'Plan: {{task.title}}' },
      },
    },
    {
      id: 'gate-plan',
      kind: 'approval',
      label: 'Akceptacja planu',
      config: { approvers: 'project_admins', criteria: 'Plan jest wykonalny, ma oszacowane ryzyka i plan testów.', requiredArtifacts: ['plan'], onReject: 'route' },
    },
    {
      id: 'implement',
      kind: 'agent',
      label: 'Implementacja',
      config: { agentSlug: 'implementer', instruction: 'Zaimplementuj zmianę zgodnie z planem.\n\nPlan:\n{{steps.plan.result}}' },
    },
    {
      id: 'review',
      kind: 'agent',
      label: 'Code review',
      config: {
        agentSlug: 'code-reviewer',
        instruction: 'Zrób code review implementacji zadania „{{task.title}}”.\n\n{{steps.implement.result}}',
        artifact: { name: 'review', title: 'Review: {{task.title}}' },
      },
    },
    {
      id: 'tests',
      kind: 'agent',
      label: 'Testy',
      config: {
        agentSlug: 'qa-tester',
        instruction: 'Przetestuj zmianę i opisz wyniki testów.\n\n{{steps.implement.result}}',
        artifact: { name: 'test-report', title: 'Raport z testów: {{task.title}}' },
      },
    },
    {
      id: 'gate-release',
      kind: 'approval',
      label: 'Zgoda na wdrożenie',
      config: { approvers: 'project_admins', criteria: 'Review i testy zakończone bez blokujących uwag.', requiredArtifacts: ['review', 'test-report'], onReject: 'route' },
    },
    { id: 'deploy', kind: 'human_task', label: 'Wdrożenie', config: { title: 'Wdróż: {{task.title}}', instruction: 'Wdróż zmianę na produkcję i potwierdź działanie.', assignee: 'starter' } },
    { id: 'end', kind: 'end', label: 'Koniec', config: {} },
  ],
  [
    { id: 'e-gate-requirements-reject', source: 'gate-requirements', target: 'requirements', condition: 'reject', label: 'Odrzucono' },
    { id: 'e-gate-plan-reject', source: 'gate-plan', target: 'plan', condition: 'reject', label: 'Odrzucono' },
    { id: 'e-gate-release-reject', source: 'gate-release', target: 'implement', condition: 'reject', label: 'Odrzucono' },
  ],
);

const bugfix = chain(
  [
    { id: 'start', kind: 'start', label: 'Start', config: {} },
    {
      id: 'triage',
      kind: 'agent',
      label: 'Analiza przyczyny',
      config: {
        agentSlug: 'bug-triager',
        instruction: 'Zweryfikuj przyczynę błędu „{{task.title}}” i oceń, czy wymaga poprawki. Zakończ odpowiedź linią „DECYZJA: popraw” albo „DECYZJA: zamknij”.\n\n{{task.description}}',
        artifact: { name: 'root-cause', title: 'Analiza: {{task.title}}' },
      },
    },
    { id: 'needs-fix', kind: 'condition', label: 'Wymaga poprawki?', config: { expression: 'lower(steps.triage.result) contains "decyzja: popraw"' } },
    { id: 'fix', kind: 'agent', label: 'Poprawka', config: { agentSlug: 'implementer', instruction: 'Przygotuj poprawkę błędu.\n\nAnaliza:\n{{steps.triage.result}}' } },
    { id: 'review', kind: 'agent', label: 'Code review', config: { agentSlug: 'code-reviewer', instruction: 'Zrób review poprawki.\n\n{{steps.fix.result}}' } },
    {
      id: 'gate',
      kind: 'approval',
      label: 'Akceptacja poprawki',
      config: { approvers: 'project_admins', criteria: 'Poprawka usuwa przyczynę i ma test regresji.', requiredArtifacts: ['root-cause'], onReject: 'route' },
    },
    { id: 'end', kind: 'end', label: 'Koniec', config: {} },
    { id: 'close', kind: 'end', label: 'Zamknięte bez zmian', config: { message: 'Błąd nie wymaga poprawki' } },
  ],
  [
    { id: 'e-gate-reject', source: 'gate', target: 'fix', condition: 'reject', label: 'Odrzucono' },
    { id: 'e-needs-fix-false', source: 'needs-fix', target: 'close', condition: 'false', label: 'Nie' },
  ],
  { close: { x: 320, y: 2 * DY + DY } },
);
// the linear chain connects needs-fix → fix unconditionally; make it the "true" branch
for (const e of bugfix.edges) if (e.source === 'needs-fix' && e.target === 'fix') Object.assign(e, { condition: 'true', label: 'Tak' });

const prReview = chain([
  { id: 'start', kind: 'start', label: 'Start', config: {} },
  {
    id: 'review',
    kind: 'agent',
    label: 'Code review',
    config: {
      agentSlug: 'code-reviewer',
      instruction: 'Zrób code review pull requesta {{context.repo}}#{{context.number}} ({{context.url}}). Przygotuj komentarz do opublikowania.',
      artifact: { name: 'review', title: 'Review PR #{{context.number}}' },
    },
  },
  {
    id: 'comment',
    kind: 'action',
    label: 'Komentarz w PR',
    config: { action: 'github.comment', params: { repo: '{{context.repo}}', number: '{{context.number}}', body: '{{steps.review.result}}' } },
  },
  { id: 'end', kind: 'end', label: 'Koniec', config: {} },
]);

const simpleApproval = chain(
  [
    { id: 'start', kind: 'start', label: 'Start', config: {} },
    {
      id: 'work',
      kind: 'agent',
      label: 'Praca agenta',
      config: { agentSlug: '', instruction: '{{task.title}}\n\n{{task.description}}', artifact: { name: 'result', title: 'Wynik: {{task.title}}' } },
    },
    { id: 'gate', kind: 'approval', label: 'Akceptacja', config: { approvers: 'starter', criteria: 'Wynik spełnia oczekiwania.', requiredArtifacts: ['result'], onReject: 'route' } },
    { id: 'end', kind: 'end', label: 'Koniec', config: {} },
  ],
  [{ id: 'e-gate-reject', source: 'gate', target: 'work', condition: 'reject', label: 'Odrzucono' }],
);

export const TEMPLATES: WorkflowTemplate[] = [
  { id: 'blank', name: 'Pusty', description: 'Tylko Start i Koniec — zbuduj własny proces.', graph: emptyGraph() },
  { id: 'agent-approval', name: 'Agent + akceptacja', description: 'Agent wykonuje pracę, człowiek zatwierdza wynik lub odsyła do poprawki.', graph: simpleApproval },
  {
    id: 'feature-delivery',
    name: 'Feature delivery',
    description: 'Wymagania → [bramka] → plan → [bramka] → implementacja → review → testy → [bramka] → wdrożenie.',
    graph: featureDelivery,
  },
  { id: 'bugfix', name: 'Bugfix z Sentry', description: 'Analiza przyczyny, warunek „czy poprawiać”, poprawka, review i akceptacja.', graph: bugfix },
  { id: 'pr-review', name: 'Code review PR', description: 'Code Reviewer ocenia PR i publikuje komentarz w GitHub.', graph: prReview },
];

export function getTemplate(id: string): WorkflowTemplate | undefined {
  return TEMPLATES.find((t) => t.id === id);
}
