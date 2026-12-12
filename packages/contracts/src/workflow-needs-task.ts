import type { Json } from './primitives.ts';
import type { WorkflowGraph } from './workflows.ts';

const TEMPLATE_EXPRESSION = /\{\{([\s\S]+?)\}\}/g;
const TASK_REFERENCE = /(?<![\w.$])task\s*[.[]/;

function textReferencesTask(text: string): boolean {
  for (const match of text.matchAll(TEMPLATE_EXPRESSION)) {
    if (TASK_REFERENCE.test(match[1] ?? '')) return true;
  }
  return false;
}

function jsonReferencesTask(value: Json | undefined): boolean {
  if (typeof value === 'string') return textReferencesTask(value);
  if (Array.isArray(value)) return value.some(jsonReferencesTask);
  if (value && typeof value === 'object') return Object.values(value).some(jsonReferencesTask);
  return false;
}

export function workflowNeedsTask(graph: Pick<WorkflowGraph, 'nodes'>): boolean {
  return graph.nodes.some((node) => jsonReferencesTask(node.config));
}
