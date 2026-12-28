import { GRAPH_MAX_ZOOM } from '../graph-view';
import { RUN_NODE_SIZE, type Point, type Rect } from '../graph-utils';

const MARGIN = 24;
const CONTROLS_BAND = 72;
const SMALLEST_READABLE_ZOOM = 0.6;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function readableViewport(input: { bounds: Rect; size: { width: number; height: number }; focus: Point | null; minZoom?: number }): { x: number; y: number; zoom: number } {
  const { bounds, size, focus, minZoom } = input;
  const fitsWidth = (size.width - 2 * MARGIN) / bounds.w;
  const fitsHeight = (size.height - MARGIN - CONTROLS_BAND) / bounds.h;
  const wholeGraph = minZoom !== undefined;
  const zoom = clamp(wholeGraph ? Math.min(fitsWidth, fitsHeight) : fitsWidth, minZoom ?? SMALLEST_READABLE_ZOOM, wholeGraph ? GRAPH_MAX_ZOOM : 1);
  const place = (length: number, start: number, extent: number, at: number, endMargin: number): number => {
    const scaled = extent * zoom;
    const free = length - MARGIN - endMargin - scaled;
    if (free >= 0) return MARGIN + free / 2 - start * zoom;
    return clamp(length / 2 - at * zoom, length - endMargin - (start + extent) * zoom, MARGIN - start * zoom);
  };
  const target = focus ? { x: focus.x + RUN_NODE_SIZE.w / 2, y: focus.y + RUN_NODE_SIZE.h / 2 } : { x: 0, y: bounds.y };
  return {
    x: place(size.width, bounds.x, bounds.w, target.x, MARGIN),
    y: place(size.height, bounds.y, bounds.h, target.y, CONTROLS_BAND),
    zoom,
  };
}
