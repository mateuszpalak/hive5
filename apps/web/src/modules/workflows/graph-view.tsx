import { useCallback, useEffect, useRef, useState } from 'react';
import { ControlButton, Controls, getViewportForBounds, MiniMap, useInternalNode, useNodesInitialized, useReactFlow, useViewportStore, type Rect, type Viewport } from '@xyflow/react';
import { Map as MapIcon, Maximize } from 'lucide-react';
import type { HiveFlowNode } from './graph-utils';
import { workflowsMessages } from './messages';

const { t: tr } = workflowsMessages;

const PANEL_MARGIN = 15;
const GAP = 24;
export const MINIMAP_SIZE = { width: 168, height: 112 } as const;
const CONTROLS_WIDTH = 26;
const controlsHeight = (buttons: number) => buttons * 27;
export const MINIMAP_MIN_CANVAS_WIDTH = 640;
export const GRAPH_MAX_ZOOM = 1.1;
export const GRAPH_MIN_ZOOM = 0.2;

type Paddings = { top: number; right: number; bottom: number; left: number };

export function fitPaddings(opts: { minimap: boolean; controlButtons: number }): Paddings[] {
  const controlsBand = PANEL_MARGIN + controlsHeight(opts.controlButtons) + GAP;
  const minimapBand = opts.minimap ? PANEL_MARGIN + MINIMAP_SIZE.height + GAP : 0;
  const above = { top: GAP, right: GAP, bottom: Math.max(controlsBand, minimapBand), left: GAP };
  const between = { top: GAP, right: opts.minimap ? PANEL_MARGIN + MINIMAP_SIZE.width + GAP : GAP, bottom: GAP, left: PANEL_MARGIN + CONTROLS_WIDTH + GAP };
  return [above, between];
}

export function fitViewport(bounds: Rect, size: { width: number; height: number }, opts: { minimap: boolean; controlButtons: number; maxZoom?: number }): Viewport {
  const views = fitPaddings(opts).map((p) => getViewportForBounds(bounds, size.width, size.height, GRAPH_MIN_ZOOM, opts.maxZoom ?? GRAPH_MAX_ZOOM, p));
  return views.reduce((best, v) => (v.zoom > best.zoom + 1e-6 ? v : best));
}

export function useFitGraph(opts: { minimap: boolean; controlButtons: number }) {
  const flow = useReactFlow();
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);
  const { minimap, controlButtons } = opts;
  return useCallback(
    (options?: { duration?: number }) => {
      const nodes = flow.getNodes();
      if (!nodes.length || !width || !height) return Promise.resolve(false);
      return flow.setViewport(fitViewport(flow.getNodesBounds(nodes), { width, height }, { minimap, controlButtons }), options);
    },
    [flow, width, height, minimap, controlButtons],
  );
}

export const READABLE_ZOOM = 0.9;

type FlowInstance = ReturnType<typeof useReactFlow<HiveFlowNode>>;

export function centerReadable(flow: FlowInstance, focus: string | null = null): void {
  if (flow.getZoom() >= READABLE_ZOOM) return;
  const nodes = flow.getNodes();
  const target = nodes.find((n) => n.id === focus) ?? nodes.find((n) => n.data.kind === 'start') ?? nodes[0];
  if (!target) return;
  const w = target.measured?.width ?? 240;
  const h = target.measured?.height ?? 80;
  void flow.setCenter(target.position.x + w / 2, target.position.y + h / 2, { zoom: READABLE_ZOOM });
}

export function InitialFit({ fit, readable = false }: { fit: () => Promise<boolean>; readable?: boolean }) {
  const flow = useReactFlow<HiveFlowNode>();
  const initialized = useNodesInitialized();
  const width = useViewportStore((s) => s.width);
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !initialized || !width) return;
    done.current = true;
    void fit().then(() => {
      if (readable) centerReadable(flow);
    });
  }, [initialized, width, fit, readable, flow]);
  return null;
}

const minimapKey = (userId: string) => `hive.workflows.minimap.${userId}`;

export function useMinimapPreference(userId: string): [boolean, (shown: boolean) => void] {
  const [shown, setShown] = useState(() => {
    try {
      return localStorage.getItem(minimapKey(userId)) !== '0';
    } catch {
      return true;
    }
  });
  const set = useCallback(
    (next: boolean) => {
      setShown(next);
      try {
        if (next) localStorage.removeItem(minimapKey(userId));
        else localStorage.setItem(minimapKey(userId), '0');
      } catch {}
    },
    [userId],
  );
  return [shown, set];
}

export function useMinimapFits(): boolean {
  return useViewportStore((s) => s.width >= MINIMAP_MIN_CANVAS_WIDTH);
}

export function GraphControls({ fit, minimap }: { fit: () => void; minimap?: { shown: boolean; onToggle: () => void } }) {
  return (
    <Controls showInteractive={false} showFitView={false} position="bottom-left" className="wf-flow-controls">
      <ControlButton onClick={fit} title={tr('fitTheWholeWorkflow')} aria-label={tr('fitTheWholeWorkflow')}>
        <Maximize aria-hidden />
      </ControlButton>
      {minimap && (
        <ControlButton
          onClick={minimap.onToggle}
          title={minimap.shown ? tr('hideTheMinimap') : tr('showTheMinimap')}
          aria-label={minimap.shown ? tr('hideTheMinimap') : tr('showTheMinimap')}
          aria-pressed={minimap.shown}
          data-pressed={minimap.shown || undefined}
        >
          <MapIcon aria-hidden />
        </ControlButton>
      )}
    </Controls>
  );
}

export function GraphMinimap() {
  return <MiniMap pannable zoomable nodeStrokeWidth={2} className="wf-minimap" style={MINIMAP_SIZE} ariaLabel={tr('minimap')} />;
}

export function useKeepInView(nodeId: string | null, minimap: boolean) {
  const flow = useReactFlow();
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);
  const measured = !!useInternalNode(nodeId ?? '')?.measured.width;
  useEffect(() => {
    if (!nodeId || !measured || !width || !height) return;
    const node = flow.getInternalNode(nodeId);
    const w = node?.measured.width;
    const h = node?.measured.height;
    if (!node || !w || !h) return;
    const { x: tx, y: ty, zoom } = flow.getViewport();
    const box = {
      left: node.internals.positionAbsolute.x * zoom + tx,
      top: node.internals.positionAbsolute.y * zoom + ty,
      right: (node.internals.positionAbsolute.x + w) * zoom + tx,
      bottom: (node.internals.positionAbsolute.y + h) * zoom + ty,
    };
    let dx = 0;
    let dy = 0;
    if (box.right > width - GAP) dx = width - GAP - box.right;
    if (box.left + dx < GAP) dx = GAP - box.left;
    if (box.bottom > height - GAP) dy = height - GAP - box.bottom;
    if (box.top + dy < GAP) dy = GAP - box.top;
    if (minimap) {
      const map = { left: width - PANEL_MARGIN - MINIMAP_SIZE.width - GAP / 2, top: height - PANEL_MARGIN - MINIMAP_SIZE.height - GAP / 2 };
      const overX = box.right + dx - map.left;
      const overY = box.bottom + dy - map.top;
      if (overX > 0 && overY > 0) {
        if (overY <= overX && box.top + dy - overY >= GAP) dy -= overY;
        else if (box.left + dx - overX >= GAP) dx -= overX;
        else dy -= overY;
      }
    }
    if (dx || dy) void flow.setViewport({ x: tx + dx, y: ty + dy, zoom }, { duration: 300 });
  }, [nodeId, measured, width, height, minimap, flow]);
}
