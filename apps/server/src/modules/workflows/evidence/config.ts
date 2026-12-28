import type { WorkflowGraph, WorkflowNode } from '@hive/contracts';
import { isRecord } from '@hive/contracts';

const CRITERIA_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;

export function evidenceCriteriaName(node: Pick<WorkflowNode, 'config'>): string | null {
  const evidence = node.config['evidence'];
  const name = isRecord(evidence) ? evidence['criteria'] : null;
  return typeof name === 'string' && CRITERIA_NAME_RE.test(name) ? name : null;
}

export function graphCriteriaName(graph: Pick<WorkflowGraph, 'nodes'>): string | null {
  for (const node of graph.nodes) {
    const name = evidenceCriteriaName(node);
    if (name) return name;
  }
  return null;
}

export function evidenceConfigIssue(node: WorkflowNode, graph: Pick<WorkflowGraph, 'nodes'>): string | null {
  if (node.config['evidence'] === undefined) return null;
  const name = evidenceCriteriaName(node);
  if (!name) return 'evidence must name the document with the acceptance criteria, for example { "criteria": "prd" }';
  if (name !== graphCriteriaName(graph)) return 'every step of a workflow must take its acceptance criteria from the same document';
  return null;
}

export function evidenceSetting(node: Pick<WorkflowNode, 'kind' | 'config'>): Record<string, unknown> {
  const criteria = node.kind === 'agent' || node.kind === 'approval' ? evidenceCriteriaName(node) : null;
  return criteria ? { evidence: { criteria } } : {};
}
