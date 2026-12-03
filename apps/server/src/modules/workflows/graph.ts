import { z } from 'zod';
import { workflowRulesFromConfig } from './gate-rules.ts';
import {
  CHOICE_KEYS,
  MAX_CHOICE_OPTIONS,
  MAX_REVIEWERS,
  reviewerSpecSchema,
  type ChoiceKey,
  type JsonObject,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowNodeKind,
} from '@hive/contracts';
import { checkExpression } from './expression.ts';

/**
 * Workflow graph format = `WorkflowGraph` from @hive/contracts:
 *
 *   nodes: { id, kind: start|end|agent|approval|condition|action|human_task, label, position: {x,y}, config }
 *   edges: { id, source, target, condition?, label? }
 *
 * For compatibility with hand-written / catalog JSON we also accept `type` instead of `kind` and
 * `data` instead of `config` (React-Flow style); `normalizeGraph` converts them.
 *
 * Node `config` per kind (all strings may use `{{variables}}`):
 *   agent:      { agentId? | agentSlug? | remoteAgentId? | remoteAgent? (A2A slug), instruction, provider?, model? (PLQ-539: the run's provider and model; checked by the agents module), reviewers? (PLQ-540 / PLQ-541: [ReviewerSpec], up to 3; [] = none; absent = the agent's setting; 2+ = one run per reviewer, findings merged), authorStep? (node id whose run wrote the code), runner? (server | my-device | device:<id>), artifact?: { name, title?, docType? }, retries?, timeoutMinutes? }
 *   approval:   { approvers: Id[] | 'project_admins' | 'org_admins' | 'starter', criteria, requiredArtifacts?: string[],
 *                 mode?: 'any' | 'all', onReject?: 'route' | 'fail', title?,
 *                 v3 rules card: requiredRoles?: OrgRole[], requiredUsers?: Id[], requiredChecks?: string[],
 *                 independentReview?: boolean, ciRepo?, ciRef?, ciPullNumber? (default: from the run context) }
 *   condition:  { expression }
 *   action:     { action: 'github.comment' | 'hive.post_message' | …, params: {…}, retries?, artifact? }
 *   human_task: { title?, instruction, assignee?: Actor | 'starter', projectId?, doneStatuses?: string[] }
 *   decision:   { question, agentSlug? | agentId? (default: the agent of the step that led here), context? }
 *               PLQ-561 (D57): advisory decision point. Its options are its outgoing edges (2-6, each
 *               labelled; edge conditions are ignored). An agent recommends one with a reason; in
 *               `ask` mode a person picks it on the run page, in "Decide and report" mode the
 *               recommendation is taken and recorded as an agent decision. Never a gate (D7).
 *   start:      {}
 *   end:        { outcome?: 'succeeded' | 'failed', message? }
 *   any node:   { join?: 'all' | 'any' }   (how to merge several incoming edges; default all)
 *
 * Edge `condition`: empty = always. Shorthands: from approval nodes `approve` / `reject`
 * (an edge without condition leaving an approval is the approve path); from condition nodes
 * `true` / `false`; `else` = taken when no sibling edge is taken. Anything else is an expression
 * evaluated with the source step's output (`output`, `decision`, `result`, `comment` + run scope).
 */

export const NODE_KINDS = ['start', 'end', 'agent', 'approval', 'condition', 'action', 'human_task', 'decision'] as const satisfies readonly WorkflowNodeKind[];

const idSchema = z.string().trim().min(1).max(80);

const jsonObject = z.record(z.string(), z.unknown()).transform((v) => v as JsonObject);

export const nodeSchema = z.object({
  id: idSchema,
  kind: z.enum(NODE_KINDS),
  label: z.string().max(200).default(''),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }).default({ x: 0, y: 0 }),
  config: jsonObject.default({}),
});

export const edgeSchema = z.object({
  id: idSchema,
  source: idSchema,
  target: idSchema,
  condition: z.string().max(2000).optional(),
  label: z.string().max(200).optional(),
});

function normalizeRawNode(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const n = { ...(raw as Record<string, unknown>) };
  if (n['kind'] === undefined && typeof n['type'] === 'string') n['kind'] = n['type'];
  if (n['config'] === undefined && n['data'] && typeof n['data'] === 'object') {
    const data = { ...(n['data'] as Record<string, unknown>) };
    if (n['label'] === undefined && typeof data['label'] === 'string') n['label'] = data['label'];
    delete data['label'];
    n['config'] = (data['config'] && typeof data['config'] === 'object' ? data['config'] : data) as unknown;
  }
  delete n['type'];
  delete n['data'];
  return n;
}

function normalizeRawEdge(raw: unknown, index: number): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const e = { ...(raw as Record<string, unknown>) };
  if (e['id'] === undefined && typeof e['source'] === 'string' && typeof e['target'] === 'string') e['id'] = `e${index + 1}-${e['source']}-${e['target']}`;
  if (e['condition'] === null) delete e['condition'];
  if (e['label'] === null) delete e['label'];
  if (e['condition'] === undefined && e['data'] && typeof e['data'] === 'object') {
    const c = (e['data'] as Record<string, unknown>)['condition'];
    if (typeof c === 'string') e['condition'] = c;
  }
  delete e['data'];
  return e;
}

export const graphSchema = z.preprocess(
  (raw) => {
    if (!raw || typeof raw !== 'object') return raw;
    const g = raw as Record<string, unknown>;
    // allow { graph: { nodes, edges } } wrappers (catalog workflow.json with metadata)
    const inner = g['graph'] && typeof g['graph'] === 'object' && !Array.isArray(g['nodes']) ? (g['graph'] as Record<string, unknown>) : g;
    return {
      nodes: Array.isArray(inner['nodes']) ? inner['nodes'].map(normalizeRawNode) : inner['nodes'],
      edges: Array.isArray(inner['edges']) ? inner['edges'].map(normalizeRawEdge) : (inner['edges'] ?? []),
    };
  },
  z.object({
    nodes: z.array(nodeSchema).max(300),
    edges: z.array(edgeSchema).max(1000),
  }),
);

/** Parse & normalize unknown JSON into a WorkflowGraph (throws ZodError). */
export function normalizeGraph(raw: unknown): WorkflowGraph {
  const g = graphSchema.parse(raw);
  return {
    nodes: g.nodes.map((n): WorkflowNode => ({ id: n.id, kind: n.kind, label: n.label, position: n.position, config: n.config })),
    edges: g.edges.map((e): WorkflowEdge => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.condition !== undefined && e.condition.trim() !== '' ? { condition: e.condition.trim() } : {}),
      ...(e.label !== undefined && e.label !== '' ? { label: e.label } : {}),
    })),
  };
}

export function emptyGraph(): WorkflowGraph {
  return {
    nodes: [
      { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
      { id: 'end', kind: 'end', label: 'End', position: { x: 0, y: 240 }, config: {} },
    ],
    edges: [{ id: 'e-start-end', source: 'start', target: 'end' }],
  };
}

// ---------------------------------------------------------------------------------------------
// Edge condition shorthands
// ---------------------------------------------------------------------------------------------

export type EdgeConditionKind =
  { kind: 'option' } | { kind: 'always' } | { kind: 'else' } | { kind: 'decision'; decision: 'approve' | 'reject' } | { kind: 'bool'; value: boolean } | { kind: 'expression'; expression: string };

const APPROVE_WORDS = new Set(['approve', 'approved', 'zatwierdzono', 'zatwierdź', 'zatwierdz', 'akceptacja', 'tak', 'yes']);
const REJECT_WORDS = new Set(['reject', 'rejected', 'odrzucono', 'odrzuć', 'odrzuc', 'odrzucenie', 'nie', 'no']);
const TRUE_WORDS = new Set(['true', 'tak', 'yes', 'prawda']);
const FALSE_WORDS = new Set(['false', 'nie', 'no', 'fałsz', 'falsz']);
const ELSE_WORDS = new Set(['else', 'inaczej', 'default', 'w przeciwnym razie']);

/** Classify an edge condition given the kind of its source node. */
export function classifyEdge(edge: Pick<WorkflowEdge, 'condition'>, sourceKind: WorkflowNodeKind): EdgeConditionKind {
  // every edge leaving a decision point is one of its options (taken when it is the one chosen)
  if (sourceKind === 'decision') return { kind: 'option' };
  const raw = (edge.condition ?? '').trim();
  const word = raw.toLowerCase();
  if (raw === '') return sourceKind === 'approval' ? { kind: 'decision', decision: 'approve' } : { kind: 'always' };
  if (ELSE_WORDS.has(word)) return { kind: 'else' };
  if (sourceKind === 'approval') {
    if (APPROVE_WORDS.has(word)) return { kind: 'decision', decision: 'approve' };
    if (REJECT_WORDS.has(word)) return { kind: 'decision', decision: 'reject' };
  }
  if (sourceKind === 'condition') {
    if (TRUE_WORDS.has(word)) return { kind: 'bool', value: true };
    if (FALSE_WORDS.has(word)) return { kind: 'bool', value: false };
  }
  return { kind: 'expression', expression: raw };
}

// ---------------------------------------------------------------------------------------------
// Decision points (PLQ-561, D57)
// ---------------------------------------------------------------------------------------------

export interface DecisionOption {
  key: ChoiceKey;
  label: string;
  edgeId: string;
  target: string;
}

/**
 * The options of a decision node: its outgoing edges in graph order, lettered A-F. The label is
 * the edge's label, else the target node's label. More than six edges: only the first six count
 * (validation reports it as an error).
 */
export function decisionOptions(graph: WorkflowGraph, nodeId: string): DecisionOption[] {
  const labels = new Map(graph.nodes.map((n) => [n.id, n.label || n.id]));
  return graph.edges
    .filter((e) => e.source === nodeId && labels.has(e.target))
    .slice(0, MAX_CHOICE_OPTIONS)
    .map((e, i) => ({ key: CHOICE_KEYS[i]!, label: (e.label?.trim() || labels.get(e.target) || e.target).slice(0, 120), edgeId: e.id, target: e.target }));
}

// ---------------------------------------------------------------------------------------------
// Structure helpers
// ---------------------------------------------------------------------------------------------

export interface GraphIndex {
  graph: WorkflowGraph;
  nodes: Map<string, WorkflowNode>;
  incoming: Map<string, WorkflowEdge[]>;
  outgoing: Map<string, WorkflowEdge[]>;
  /** edges closing a cycle (DFS back edges): loops such as "rejected → back to implementation" */
  backEdges: Set<string>;
  startIds: string[];
}

const indexCache = new WeakMap<WorkflowGraph, GraphIndex>();

export function indexGraph(graph: WorkflowGraph): GraphIndex {
  const cached = indexCache.get(graph);
  if (cached) return cached;
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const incoming = new Map<string, WorkflowEdge[]>();
  const outgoing = new Map<string, WorkflowEdge[]>();
  for (const n of graph.nodes) {
    incoming.set(n.id, []);
    outgoing.set(n.id, []);
  }
  for (const e of graph.edges) {
    if (!nodes.has(e.source) || !nodes.has(e.target)) continue;
    outgoing.get(e.source)!.push(e);
    incoming.get(e.target)!.push(e);
  }
  const startIds = graph.nodes.filter((n) => n.kind === 'start').map((n) => n.id);

  // iterative DFS: start nodes first, then any unvisited node (so every cycle gets a back edge)
  const backEdges = new Set<string>();
  const state = new Map<string, 'visiting' | 'done'>();
  const roots = [...startIds, ...graph.nodes.map((n) => n.id)];
  for (const root of roots) {
    if (state.has(root)) continue;
    const stack: { id: string; i: number }[] = [{ id: root, i: 0 }];
    state.set(root, 'visiting');
    while (stack.length) {
      const top = stack.at(-1)!;
      const outs = outgoing.get(top.id) ?? [];
      if (top.i >= outs.length) {
        state.set(top.id, 'done');
        stack.pop();
        continue;
      }
      const edge = outs[top.i++]!;
      const st = state.get(edge.target);
      if (st === 'visiting') backEdges.add(edge.id);
      else if (st === undefined) {
        state.set(edge.target, 'visiting');
        stack.push({ id: edge.target, i: 0 });
      }
    }
  }
  const idx: GraphIndex = { graph, nodes, incoming, outgoing, backEdges, startIds };
  indexCache.set(graph, idx);
  return idx;
}

/** Nodes reachable from `from` following forward (non-back) edges, including `from`. */
export function forwardReachable(idx: GraphIndex, from: string): Set<string> {
  const seen = new Set<string>([from]);
  const queue = [from];
  while (queue.length) {
    const id = queue.shift()!;
    for (const e of idx.outgoing.get(id) ?? []) {
      if (idx.backEdges.has(e.id) || seen.has(e.target)) continue;
      seen.add(e.target);
      queue.push(e.target);
    }
  }
  return seen;
}

/** Nodes reachable from start nodes following any edge. */
export function reachableFromStart(idx: GraphIndex): Set<string> {
  const seen = new Set<string>(idx.startIds);
  const queue = [...idx.startIds];
  while (queue.length) {
    const id = queue.shift()!;
    for (const e of idx.outgoing.get(id) ?? []) {
      if (seen.has(e.target)) continue;
      seen.add(e.target);
      queue.push(e.target);
    }
  }
  return seen;
}

// ---------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------

export interface GraphIssue {
  level: 'error' | 'warning';
  message: string;
  nodeId?: string;
  edgeId?: string;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** Structural + config checks. Errors block starting a run; warnings are shown in the editor. */
export function validateGraph(graph: WorkflowGraph): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const ids = new Set<string>();
  for (const n of graph.nodes) {
    if (ids.has(n.id)) issues.push({ level: 'error', nodeId: n.id, message: `Duplicate node identifier "${n.id}"` });
    ids.add(n.id);
  }
  const edgeIds = new Set<string>();
  for (const e of graph.edges) {
    if (edgeIds.has(e.id)) issues.push({ level: 'error', edgeId: e.id, message: `Duplicate edge identifier "${e.id}"` });
    edgeIds.add(e.id);
    if (!ids.has(e.source) || !ids.has(e.target)) issues.push({ level: 'error', edgeId: e.id, message: 'The edge points to a node that does not exist' });
  }
  const idx = indexGraph(graph);
  if (idx.startIds.length === 0) issues.push({ level: 'error', message: 'The workflow must have a Start node' });
  if (idx.startIds.length > 1) issues.push({ level: 'warning', message: 'The workflow has several Start nodes; all of them start in parallel' });
  if (!graph.nodes.some((n) => n.kind === 'end')) issues.push({ level: 'warning', message: 'No End node; the run ends when there is nothing left to do' });

  const reachable = reachableFromStart(idx);
  for (const n of graph.nodes) {
    const c = n.config;
    const name = n.label || n.id;
    const incoming = idx.incoming.get(n.id) ?? [];
    const outgoing = idx.outgoing.get(n.id) ?? [];
    if (n.kind !== 'start' && idx.startIds.length > 0 && !reachable.has(n.id)) {
      issues.push({ level: 'warning', nodeId: n.id, message: `Node "${name}" cannot be reached from Start` });
    }
    if (n.kind !== 'end' && outgoing.length === 0 && graph.nodes.length > 1) {
      issues.push({ level: 'warning', nodeId: n.id, message: `Node "${name}" has no way out` });
    }
    switch (n.kind) {
      case 'start':
        if (incoming.length) issues.push({ level: 'error', nodeId: n.id, message: 'No edges can lead to the Start node' });
        break;
      case 'end':
        if (outgoing.length) issues.push({ level: 'warning', nodeId: n.id, message: 'Edges going out of the End node are ignored' });
        break;
      case 'agent':
        if (!str(c['agentId']) && !str(c['agentSlug']) && !str(c['remoteAgentId']) && !str(c['remoteAgent'])) issues.push({ level: 'error', nodeId: n.id, message: `Node "${name}": choose an agent` });
        if (!str(c['instruction'])) issues.push({ level: 'warning', nodeId: n.id, message: `Node "${name}": no instruction for the agent` });
        if (str(c['runner']) && !/^(server|my-device|device:[A-Za-z0-9_-]{1,80})$/.test(str(c['runner']))) {
          issues.push({ level: 'error', nodeId: n.id, message: `Node "${name}": invalid runner (server, my-device or device:<id>)` });
        }
        // PLQ-540 / PLQ-541 (D52): up to 3 reviewers, each a model or "different from the author"
        if (c['reviewers'] !== undefined) {
          const list = c['reviewers'];
          if (!Array.isArray(list) || list.length > MAX_REVIEWERS || !list.every((r) => reviewerSpecSchema.safeParse(r).success)) {
            issues.push({ level: 'error', nodeId: n.id, message: `Node "${name}": up to ${MAX_REVIEWERS} reviewers, each a model or "different from the author"` });
          }
        }
        if (str(c['authorStep']) && !ids.has(str(c['authorStep']))) {
          issues.push({ level: 'error', nodeId: n.id, message: `Node "${name}": the author step "${str(c['authorStep'])}" does not exist` });
        }
        break;
      case 'approval': {
        const approvers = c['approvers'];
        if (approvers === undefined || (Array.isArray(approvers) && approvers.length === 0)) {
          issues.push({ level: 'warning', nodeId: n.id, message: `Gate "${name}": no approvers; the person who starts the run approves` });
        }
        if (!str(c['criteria'])) issues.push({ level: 'warning', nodeId: n.id, message: `Gate "${name}": no acceptance criteria` });
        const rejectEdges = outgoing.filter((e) => {
          const k = classifyEdge(e, 'approval');
          return k.kind === 'decision' && k.decision === 'reject';
        });
        if (c['onReject'] === 'route' && rejectEdges.length === 0) {
          issues.push({ level: 'warning', nodeId: n.id, message: `Gate "${name}": no "rejected" path; a rejection ends the run with an error` });
        }
        break;
      }
      case 'condition': {
        const expr = str(c['expression']);
        if (!expr) issues.push({ level: 'error', nodeId: n.id, message: `Condition "${name}": no expression` });
        else {
          const err = checkExpression(expr);
          if (err) issues.push({ level: 'error', nodeId: n.id, message: `Condition "${name}": ${err}` });
        }
        break;
      }
      case 'action': {
        const action = str(c['action']);
        if (!action) issues.push({ level: 'error', nodeId: n.id, message: `Action "${name}": choose an action` });
        else if (!/^[a-z0-9-]+\.[a-z0-9_.-]+$/i.test(action)) issues.push({ level: 'error', nodeId: n.id, message: `Action "${name}": the name must have the form app.action` });
        break;
      }
      case 'human_task':
        if (!str(c['title']) && !n.label) issues.push({ level: 'warning', nodeId: n.id, message: 'Human task without a title' });
        break;
      case 'decision': {
        if (!str(c['question'])) issues.push({ level: 'warning', nodeId: n.id, message: `Decision point "${name}": no question; the node name is asked` });
        if (outgoing.length < 2 || outgoing.length > MAX_CHOICE_OPTIONS) {
          issues.push({ level: 'error', nodeId: n.id, message: `Decision point "${name}": give it 2 to ${MAX_CHOICE_OPTIONS} outgoing edges (its options)` });
        }
        for (const e of outgoing) {
          if (!e.label?.trim()) issues.push({ level: 'warning', edgeId: e.id, message: `Decision point "${name}": label this option; the next step's name is used` });
          if (e.condition?.trim()) issues.push({ level: 'warning', edgeId: e.id, message: `Decision point "${name}": edge conditions are ignored; the chosen option decides the path` });
        }
        const hasAgent = !!(str(c['agentId']) || str(c['agentSlug']));
        const agentBefore = incoming.some((e) => idx.nodes.get(e.source)?.kind === 'agent');
        if (!hasAgent && !agentBefore) {
          issues.push({ level: 'warning', nodeId: n.id, message: `Decision point "${name}": no agent recommends an option (choose one, or put it after an agent step); a person picks` });
        }
        break;
      }
    }
  }
  for (const e of graph.edges) {
    const src = idx.nodes.get(e.source);
    if (!src) continue;
    const k = classifyEdge(e, src.kind);
    if (k.kind === 'expression') {
      const err = checkExpression(k.expression);
      if (err) issues.push({ level: 'error', edgeId: e.id, message: `Edge condition: ${err}` });
    }
  }
  return issues;
}

export function hasErrors(issues: GraphIssue[]): boolean {
  return issues.some((i) => i.level === 'error');
}

// ---------------------------------------------------------------------------------------------
// approval gate protection
// ---------------------------------------------------------------------------------------------

export interface ApprovalChange {
  nodeId: string;
  label: string;
  /** removed = the gate is gone (or changed kind); changed = protected fields / routing differ */
  change: 'removed' | 'changed';
  fields: string[];
}

/** Gate settings only an admin may change: who approves, how many, against which criteria. */
const PROTECTED_APPROVAL_FIELDS = ['approvers', 'mode', 'minApprovals', 'criteria', 'requiredArtifacts', 'rules'] as const;

function approvalField(config: Record<string, unknown>, key: (typeof PROTECTED_APPROVAL_FIELDS)[number]): string {
  const v = config[key];
  switch (key) {
    case 'approvers': {
      if (v === undefined || v === null || v === '') return JSON.stringify('starter');
      if (Array.isArray(v)) return JSON.stringify([...v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x)))].sort());
      return JSON.stringify(v);
    }
    case 'mode':
      return v === 'all' ? 'all' : 'any';
    case 'minApprovals':
      return typeof v === 'number' && v > 1 ? String(Math.floor(v)) : typeof v === 'string' && Number(v) > 1 ? String(Math.floor(Number(v))) : '';
    case 'criteria':
      return typeof v === 'string' ? v.trim() : '';
    case 'requiredArtifacts':
      return JSON.stringify(Array.isArray(v) ? [...v.map(String)].sort() : []);
    case 'rules': {
      // v3 gate rules on the node (PLAN §15.1 p.12) and the commit whose CI they check
      const rules = workflowRulesFromConfig(config);
      return JSON.stringify({
        roles: [...(rules.requiredRoles ?? [])].sort(),
        users: [...(rules.requiredUserIds ?? [])].sort(),
        checks: [...(rules.requiredChecks ?? [])].sort(),
        independent: rules.independentReview === true,
        ci: [config['ciRepo'] ?? '', config['ciRef'] ?? '', config['ciPullNumber'] ?? ''].map((x) => String(x).trim()),
      });
    }
  }
}

function gateRouting(graph: WorkflowGraph, nodeId: string): string {
  return JSON.stringify(
    graph.edges
      .filter((e) => e.source === nodeId)
      .map((e) => `${e.target}|${classifyEdge(e, 'approval').kind}|${(e.condition ?? '').trim().toLowerCase()}`)
      .sort(),
  );
}

/**
 * Approval gates of `prev` that `next` removes or weakens (approvers, mode, min approvals,
 * criteria, required artifacts or the decision routing). New gates are not listed: adding a gate
 * only adds control.
 */
export function approvalChanges(prev: WorkflowGraph, next: WorkflowGraph): ApprovalChange[] {
  const out: ApprovalChange[] = [];
  const nextNodes = new Map(next.nodes.map((n) => [n.id, n]));
  for (const before of prev.nodes) {
    if (before.kind !== 'approval') continue;
    const after = nextNodes.get(before.id);
    if (!after || after.kind !== 'approval') {
      out.push({ nodeId: before.id, label: before.label || before.id, change: 'removed', fields: [] });
      continue;
    }
    const fields: string[] = PROTECTED_APPROVAL_FIELDS.filter((k) => approvalField(before.config, k) !== approvalField(after.config, k));
    if (gateRouting(prev, before.id) !== gateRouting(next, before.id)) fields.push('edges');
    if (fields.length) out.push({ nodeId: before.id, label: after.label || before.label || before.id, change: 'changed', fields });
  }
  return out;
}
