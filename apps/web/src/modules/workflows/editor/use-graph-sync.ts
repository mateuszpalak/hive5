import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { WorkflowGraph } from '@hive/contracts';
import { validateGraph } from '../api';
import { nodeSubtitle, type HiveFlowEdge, type HiveFlowNode } from '../graph-utils';
import type { GraphIssue } from '../types';

type SetNodes = Dispatch<SetStateAction<HiveFlowNode[]>>;
type SetEdges = Dispatch<SetStateAction<HiveFlowEdge[]>>;

export function useGraphValidation(initial: GraphIssue[], graph: WorkflowGraph, sig: string): [GraphIssue[], Dispatch<SetStateAction<GraphIssue[]>>] {
  const [issues, setIssues] = useState<GraphIssue[]>(initial);
  const validateSeq = useRef(0);
  useEffect(() => {
    const seq = ++validateSeq.current;
    const t = setTimeout(() => {
      validateGraph(graph).then(
        (res) => seq === validateSeq.current && setIssues(res),
        () => {},
      );
    }, 500);
    return () => clearTimeout(t);
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  return [issues, setIssues];
}

export function useNodeDecorations(issues: GraphIssue[], names: Map<string, string>, setNodes: SetNodes): void {
  useEffect(() => {
    setNodes((ns) =>
      ns.map((n) => {
        const nodeIssues = issues.filter((i) => i.nodeId === n.id).map((i) => ({ level: i.level, message: i.message }));
        const subtitle = nodeSubtitle({ kind: n.data.kind, config: n.data.config }, { agents: names });
        if (JSON.stringify(nodeIssues) === JSON.stringify(n.data.issues ?? []) && subtitle === n.data.subtitle) return n;
        const { issues: _old, ...rest } = n.data;
        return { ...n, data: { ...rest, subtitle, ...(nodeIssues.length ? { issues: nodeIssues } : {}) } };
      }),
    );
  }, [issues, names, setNodes]);
}

export function useLockedDeletable(lockedGates: Set<string>, savedEdgeIds: Set<string>, setNodes: SetNodes, setEdges: SetEdges): void {
  useEffect(() => {
    setNodes((ns) => ns.map((n) => (n.deletable === !lockedGates.has(n.id) ? n : { ...n, deletable: !lockedGates.has(n.id) })));
    setEdges((es) =>
      es.map((e) => {
        const deletable = !(lockedGates.has(e.source) && savedEdgeIds.has(e.id));
        return e.deletable === deletable ? e : { ...e, deletable };
      }),
    );
  }, [lockedGates, savedEdgeIds, setNodes, setEdges]);
}

export function useUnloadWarning(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);
}

export function useSaveShortcut(dirty: boolean, doSave: () => Promise<void>): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (dirty) void doSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dirty, doSave]);
}
