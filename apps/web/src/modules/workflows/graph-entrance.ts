import { createContext, useContext, useState } from 'react';

const WHOLE_WAVE_MS = 320;
const NEXT_GAP = 0.8;
const EDGE_AFTER_STEP_MS = 90;

export type EntranceDelays = ReadonlyMap<string, number>;

export function entranceDelays(nodes: readonly { id: string; position: { x: number; y: number } }[]): EntranceDelays {
  const rows = [...new Set(nodes.map((n) => n.position.y))].sort((a, b) => a - b);
  return new Map(nodes.map((n) => [n.id, Math.round(WHOLE_WAVE_MS * (1 - NEXT_GAP ** rows.indexOf(n.position.y)))]));
}

export const GraphEntranceContext = createContext<EntranceDelays>(new Map());

export function useOpeningDelays(nodes: readonly { id: string; position: { x: number; y: number } }[]): EntranceDelays {
  const [delays] = useState(() => entranceDelays(nodes));
  return delays;
}

export function useStepEntrance(id: string): { className: string; style: React.CSSProperties } {
  const delay = useContext(GraphEntranceContext).get(id);
  return { className: delay === undefined ? 'wf-step-added' : 'wf-step-enter', style: { animationDelay: `${delay ?? 0}ms` } };
}

export function useEdgeEntrance(source: string, target: string): { added: boolean; delay: number } {
  const delays = useContext(GraphEntranceContext);
  const [added] = useState(() => !delays.has(source) || !delays.has(target));
  return { added, delay: added ? 0 : (delays.get(target) ?? 0) + EDGE_AFTER_STEP_MS };
}
