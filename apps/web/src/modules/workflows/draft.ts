import { useSyncExternalStore } from 'react';
import type { Id, WorkflowDraftGateChange, WorkflowDraftResponse, WorkflowGraph } from '@hive/contracts';
import { ApiError } from '@/shell';
import { workflowsMessages } from './messages';

const { t: tr } = workflowsMessages;

/**
 * PLQ-528: the workflow draft the person is looking at. It lives only in memory (never in the
 * database, never in browser storage): "Describe workflow" puts it here and opens
 * `/workflows/draft`; the normal Save there creates the workflow and clears it.
 */
export interface DraftSession {
  /** the person's description (refinements send it again with the current graph) */
  description: string;
  projectId: Id | null;
  response: WorkflowDraftResponse;
}

let current: DraftSession | null = null;
const listeners = new Set<() => void>();

export const draftStore = {
  get: (): DraftSession | null => current,
  set(next: DraftSession | null): void {
    current = next;
    listeners.forEach((fn) => fn());
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useDraftSession(): DraftSession | null {
  return useSyncExternalStore(draftStore.subscribe, draftStore.get, draftStore.get);
}

/**
 * A refined draft keeps the positions the person sees: a node that is still there (same id) stays
 * where it is on the canvas; only new nodes take the position the server suggested.
 */
export function keepNodePositions(next: WorkflowGraph, shown: { id: string; position: { x: number; y: number } }[]): WorkflowGraph {
  const positions = new Map(shown.map((n) => [n.id, n.position]));
  return {
    ...next,
    nodes: next.nodes.map((n) => {
      const pos = positions.get(n.id);
      return pos ? { ...n, position: { x: pos.x, y: pos.y } } : n;
    }),
  };
}

/**
 * Gate changes add up over several refinements, so a gate removed two refinements ago is still
 * listed before saving. A gate that comes back (same id in the new graph) is no longer "removed".
 */
export function mergeGateChanges(before: WorkflowDraftGateChange[], next: WorkflowDraftGateChange[], graph: WorkflowGraph): WorkflowDraftGateChange[] {
  const present = new Set(graph.nodes.filter((n) => n.kind === 'approval').map((n) => n.id));
  const byNode = new Map<string, WorkflowDraftGateChange>();
  for (const c of [...before, ...next]) {
    const prev = byNode.get(c.nodeId);
    const change = c.change === 'removed' || prev?.change === 'removed' ? 'removed' : 'changed';
    byNode.set(c.nodeId, { nodeId: c.nodeId, label: c.label || prev?.label || c.nodeId, change, fields: [...new Set([...(prev?.fields ?? []), ...c.fields])] });
  }
  const out: WorkflowDraftGateChange[] = [];
  for (const c of byNode.values()) {
    if (c.change === 'removed' && present.has(c.nodeId)) out.push({ ...c, change: 'changed' });
    else out.push(c);
  }
  return out;
}

/** What the dialog / panel shows for a failed draft request, and what would let the person go on. */
export interface DraftErrorView {
  message: string;
  /** what would allow the action */
  hint: string | null;
  /** a link to the AI accounts settings (no account connected) */
  settingsLink: boolean;
  /** PLQ-571: a link to Settings, Devices (the draft runs on the person's own device, none is online) */
  devicesLink?: boolean;
}

export function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export function draftErrorView(err: unknown): DraftErrorView {
  if (!(err instanceof ApiError)) return { message: err instanceof Error && err.message ? err.message : tr('draft.error.generic'), hint: null, settingsLink: false };
  switch (err.code) {
    case 'payer_no_account':
      return { message: tr('draft.error.noAccount'), hint: tr('draft.error.noAccountHint'), settingsLink: true };
    case 'payer_no_device':
      return (err.details as { reason?: unknown } | undefined)?.reason === 'device_outdated'
        ? { message: tr('draft.error.deviceOutdated'), hint: tr('draft.error.deviceOutdatedHint'), settingsLink: false, devicesLink: true }
        : { message: tr('draft.error.noDevice'), hint: tr('draft.error.noDeviceHint'), settingsLink: false, devicesLink: true };
    case 'limit_exhausted':
      return { message: tr('draft.error.limit'), hint: tr('draft.error.limitHint'), settingsLink: false };
    case 'workflow_draft_failed': {
      const attempts = typeof (err.details as { attempts?: unknown } | undefined)?.attempts === 'number' ? (err.details as { attempts: number }).attempts : null;
      return { message: err.message, hint: attempts ? tr('draft.error.failedAttempts', { count: attempts }) : null, settingsLink: false };
    }
    case 'provider_error':
    case 'provider_unavailable':
    case 'service_unavailable':
      return { message: err.message, hint: tr('draft.error.tryAgain'), settingsLink: false };
    default:
      return { message: err.message, hint: null, settingsLink: false };
  }
}
