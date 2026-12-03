import { useCallback, useEffect, useRef, useState } from 'react';
import { ControlButton, Controls, getViewportForBounds, MiniMap, useNodesInitialized, useReactFlow, useViewportStore, type Rect, type Viewport } from '@xyflow/react';
import { Map as MapIcon, Maximize } from 'lucide-react';
import { workflowsMessages } from './messages';

const { t: tr } = workflowsMessages;

/**
 * The graph canvas's overlays (the controls bottom-left, the minimap bottom-right) and a fit that
 * keeps every step clear of them. Shared by the editor and the run page.
 *
 * Since @xyflow/react 13 a numeric fitView padding is pixels (it was a fraction before), so the old
 * `padding: 0.2` fitted the graph edge to edge and put the lowest steps under the minimap.
 */

/** xyflow's `.react-flow__panel` margin */
const PANEL_MARGIN = 15;
/** space kept between the graph and the canvas edge or an overlay */
const GAP = 24;
export const MINIMAP_SIZE = { width: 168, height: 112 } as const;
/** the controls: zoom in, zoom out, fit and (in the editor) the minimap toggle, 26 px each */
const CONTROLS_WIDTH = 26;
const controlsHeight = (buttons: number) => buttons * 27;
/** below this canvas width the minimap would crowd the graph (narrow windows, the editor's panel open) */
export const MINIMAP_MIN_CANVAS_WIDTH = 640;
export const GRAPH_MAX_ZOOM = 1.1;
export const GRAPH_MIN_ZOOM = 0.2;

type Paddings = { top: number; right: number; bottom: number; left: number };

/**
 * The ways to keep the overlays clear: everything above them (a band at the bottom) or everything
 * between them (a column on each side). The fit takes whichever leaves the graph bigger.
 */
export function fitPaddings(opts: { minimap: boolean; controlButtons: number }): Paddings[] {
  const controlsBand = PANEL_MARGIN + controlsHeight(opts.controlButtons) + GAP;
  const minimapBand = opts.minimap ? PANEL_MARGIN + MINIMAP_SIZE.height + GAP : 0;
  const above = { top: GAP, right: GAP, bottom: Math.max(controlsBand, minimapBand), left: GAP };
  const between = { top: GAP, right: opts.minimap ? PANEL_MARGIN + MINIMAP_SIZE.width + GAP : GAP, bottom: GAP, left: PANEL_MARGIN + CONTROLS_WIDTH + GAP };
  return [above, between];
}

/** The viewport that shows `bounds` biggest while keeping it clear of the overlays. */
export function fitViewport(bounds: Rect, size: { width: number; height: number }, opts: { minimap: boolean; controlButtons: number; maxZoom?: number }): Viewport {
  const views = fitPaddings(opts).map((p) => getViewportForBounds(bounds, size.width, size.height, GRAPH_MIN_ZOOM, opts.maxZoom ?? GRAPH_MAX_ZOOM, p));
  return views.reduce((best, v) => (v.zoom > best.zoom + 1e-6 ? v : best));
}

/** Fits the whole graph into the canvas, clear of the controls and (when shown) the minimap. */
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

/** The first view: fit once, as soon as the nodes have their size and the canvas has one. */
export function InitialFit({ fit, onFitted }: { fit: () => Promise<boolean>; onFitted?: () => void }) {
  const initialized = useNodesInitialized();
  const width = useViewportStore((s) => s.width);
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !initialized || !width) return;
    done.current = true;
    void fit().then(() => onFitted?.());
  }, [initialized, width, fit, onFitted]);
  return null;
}

const minimapKey = (userId: string) => `hive.workflows.minimap.${userId}`;

/** Show the minimap? On by default; the person's choice is remembered per user on this device. */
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
      } catch {
        /* storage unavailable (private mode) */
      }
    },
    [userId],
  );
  return [shown, set];
}

/** Is the canvas wide enough for the minimap to help rather than cover the graph? */
export function useMinimapFits(): boolean {
  return useViewportStore((s) => s.width >= MINIMAP_MIN_CANVAS_WIDTH);
}

/** Zoom, fit (clear of the overlays) and, when `minimap` is given, the minimap toggle. */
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

/**
 * Keeps the selected step in view and clear of the minimap: after it is selected, and when the
 * canvas narrows (the editor's panel opening) or the minimap appears, the graph pans just enough.
 */
export function useKeepInView(nodeId: string | null, minimap: boolean) {
  const flow = useReactFlow();
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);
  useEffect(() => {
    if (!nodeId || !width || !height) return;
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
    // bring it fully into the canvas first (the panel may have covered it)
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
      // under the minimap: move it the shorter way out (up or left)
      if (overX > 0 && overY > 0) {
        if (overY <= overX && box.top + dy - overY >= GAP) dy -= overY;
        else if (box.left + dx - overX >= GAP) dx -= overX;
        else dy -= overY;
      }
    }
    if (dx || dy) void flow.setViewport({ x: tx + dx, y: ty + dy, zoom }, { duration: 200 });
  }, [nodeId, width, height, minimap, flow]);
}
