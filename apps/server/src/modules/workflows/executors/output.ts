import type { AgentRunEvent, JsonObject, KnowledgeDocType, WorkflowNode } from '@hive/contracts';
import { s } from './util.ts';

const DOC_TYPES = new Set<KnowledgeDocType>(['note', 'prd', 'adr', 'acceptance_criteria', 'guideline', 'artifact']);

export interface ArtifactSpec {
  name: string;
  title: string;
  docType: KnowledgeDocType;
}

export function artifactSpec(input: JsonObject, node: WorkflowNode): ArtifactSpec | null {
  const a = input['artifact'];
  if (!a) return null;
  if (typeof a === 'string') return a.trim() ? { name: a.trim(), title: node.label || a.trim(), docType: 'artifact' } : null;
  if (a === true) return { name: node.id, title: node.label || node.id, docType: 'artifact' };
  if (typeof a === 'object' && !Array.isArray(a)) {
    const name = s(a['name']) || s(a['key']);
    if (!name) return null;
    const type = s(a['type']) as KnowledgeDocType;
    return { name, title: s(a['title']) || node.label || name, docType: DOC_TYPES.has(type) ? type : 'artifact' };
  }
  return null;
}

export function extractJsonBlock(text: string): JsonObject | null {
  const blocks = [...text.matchAll(/```(?:json|JSON)?\s*\n([\s\S]*?)```/g)];
  for (let i = blocks.length - 1; i >= 0; i--) {
    try {
      const v = JSON.parse(blocks[i]![1]!.trim()) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as JsonObject;
    } catch {}
  }
  const trimmed = text.trim();
  const brace = trimmed.lastIndexOf('\n{');
  if (trimmed.endsWith('}') && brace >= 0) {
    try {
      const v = JSON.parse(trimmed.slice(brace + 1)) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as JsonObject;
    } catch {
      return null;
    }
  }
  return null;
}

export function describeEvent(ev: AgentRunEvent): string | null {
  switch (ev.type) {
    case 'message':
      return ev.text.trim() ? ev.text.trim() : null;
    case 'tool_use':
      return `→ tool: ${ev.name}`;
    case 'tool_result':
      return ev.isError ? `✗ tool error (${ev.id})` : null;
    case 'error':
      return `Error: ${ev.message}`;
    case 'approval_request':
      return `The agent asks for permission: ${ev.title}`;
    case 'status':
      return ev.status === 'blocked' ? 'The agent is waiting for a human decision' : null;
    default:
      return null;
  }
}
