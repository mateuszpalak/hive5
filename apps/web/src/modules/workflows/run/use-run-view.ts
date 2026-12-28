import { useEffect, useMemo, useRef, useState } from 'react';
import { useNodesState } from '@xyflow/react';
import { celebrate } from '@/ui/celebrate';
import { celebrationFor, celebrationSnapshot, type CelebrationSnapshot } from '../gate-decision';
import { graphToFlow, latestSteps, type HiveFlowNode } from '../graph-utils';
import type { Catalog, RunDetail, RunStep } from '../types';
import { runEdgeRoutes } from './run-edge-routes';
import { runColumnLayout } from './run-layout';

export function useRunCelebrations(detail: RunDetail) {
  const prev = useRef<{ runId: string; snap: CelebrationSnapshot } | null>(null);
  useEffect(() => {
    const snap = celebrationSnapshot(detail);
    const before = prev.current?.runId === detail.run.id ? prev.current.snap : null;
    const kind = celebrationFor(before, snap);
    if (kind) celebrate({ kind });
    prev.current = { runId: detail.run.id, snap };
  }, [detail]);
}

function pickFocus(detail: RunDetail): string | null {
  const latest = latestSteps(detail.run.steps);
  const order: RunStep['status'][] = ['needs_review', 'blocked', 'failed', 'running'];
  for (const st of order) {
    const s = Object.values(latest).find((x) => x.status === st);
    if (s) return s.nodeId;
  }
  return null;
}

export function useAgentNames(catalog: Catalog | undefined) {
  return useMemo(() => {
    const m = new Map<string, string>();
    for (const a of catalog?.agents ?? []) {
      m.set(a.id, a.name);
      m.set(a.slug, a.name);
    }
    for (const r of catalog?.remoteAgents ?? []) {
      m.set(`a2a:${r.slug}`, r.name);
      m.set(`a2a:${r.id}`, r.name);
    }
    return m;
  }, [catalog]);
}

export function useRunGraph(detail: RunDetail, catalog: Catalog | undefined, initialNode: string | null, waitingForYou: ReadonlySet<string>) {
  const { run, graph } = detail;
  const latest = useMemo(() => latestSteps(run.steps), [run.steps]);
  const names = useAgentNames(catalog);
  const layout = useMemo(() => {
    const laidOut = runColumnLayout(graph);
    return { laidOut, ...runEdgeRoutes(laidOut) };
  }, [graph]);
  const computed = useMemo(
    () => graphToFlow(layout.laidOut, { steps: latest, edgeStates: run.edgeStates, agentNames: names, routes: layout.routes, routeLabels: layout.labels }),
    [layout, latest, run.edgeStates, names],
  );
  const [selected, setSelected] = useState<string | null>(() => (initialNode && graph.nodes.some((n) => n.id === initialNode) ? initialNode : pickFocus(detail)));
  const [nodes, setNodes, onNodesChange] = useNodesState<HiveFlowNode>(computed.nodes);
  useEffect(() => {
    setNodes((prev) =>
      computed.nodes.map((n) => ({
        ...n,
        data: waitingForYou.has(n.id) ? { ...n.data, waitingForYou: true } : n.data,
        selected: n.id === selected,
        ...(prev.find((p) => p.id === n.id)?.measured ? { measured: prev.find((p) => p.id === n.id)!.measured! } : {}),
      })),
    );
  }, [computed, selected, setNodes, waitingForYou]);
  const lastFocus = useRef<string | null>(null);
  useEffect(() => {
    const f = pickFocus(detail);
    if (f && f !== lastFocus.current && (!selected || latest[selected]?.status === 'succeeded')) setSelected(f);
    lastFocus.current = f;
  }, [detail]); // eslint-disable-line react-hooks/exhaustive-deps
  return { edges: computed.edges, bounds: layout.bounds, selected, setSelected, nodes, onNodesChange };
}
