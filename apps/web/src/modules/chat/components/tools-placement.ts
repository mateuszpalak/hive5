export type ToolsPlacement = 'beside' | 'beside-low' | 'above' | 'below' | 'inside' | 'inside-low' | 'corner';

export interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface ToolsGeometry {
  layout: 'bubbles' | 'flat';
  mine: boolean;
  bubble: Box;
  bounds: { left: number; right: number };
  viewport: { top: number; bottom: number };
  tools: { width: number; height: number };
  above: Box[];
  below: Box[];
  offset: number;
}

export const TOOLS_PADDING_OVERLAP = 4;
export const TOOLS_BESIDE_INSET = 4;
export const TOOLS_GAP = 6;
export const TOOLS_INSIDE_INSET = 4;
export const FLAT_CORNER_RAISE = 22;
export const FLAT_CORNER_OUTSET = 8;
const CLEARANCE = 2;

const hits = (a: Box, boxes: Box[]) => boxes.some((b) => a.left < b.right + CLEARANCE && a.right > b.left - CLEARANCE && a.top < b.bottom + CLEARANCE && a.bottom > b.top - CLEARANCE);

export function chooseToolsPlacement(g: ToolsGeometry): ToolsPlacement {
  const { bubble, tools } = g;
  if (g.layout === 'flat') {
    const top = bubble.top - FLAT_CORNER_RAISE;
    const corner = { left: bubble.right + FLAT_CORNER_OUTSET - tools.width, right: bubble.right + FLAT_CORNER_OUTSET, top, bottom: top + tools.height };
    return hits(corner, g.above) ? 'inside' : 'corner';
  }
  const besideFits = g.mine ? bubble.left - g.offset - tools.width >= g.bounds.left + CLEARANCE : bubble.right + g.offset + tools.width <= g.bounds.right - CLEARANCE;
  if (besideFits) return bubble.top + TOOLS_BESIDE_INSET >= g.viewport.top ? 'beside' : 'beside-low';
  const x = g.mine ? { left: bubble.left, right: bubble.left + tools.width } : { left: bubble.right - tools.width, right: bubble.right };
  const up = { ...x, top: bubble.top + TOOLS_PADDING_OVERLAP - tools.height, bottom: bubble.top + TOOLS_PADDING_OVERLAP };
  const down = { ...x, top: bubble.bottom - TOOLS_PADDING_OVERLAP, bottom: bubble.bottom - TOOLS_PADDING_OVERLAP + tools.height };
  const upInView = up.top >= g.viewport.top;
  if (upInView && !hits(up, g.above)) return 'above';
  if (down.bottom <= g.viewport.bottom && !hits(down, g.below)) return 'below';
  if (bubble.top + TOOLS_INSIDE_INSET >= g.viewport.top && bubble.top + TOOLS_INSIDE_INSET + tools.height <= g.viewport.bottom) return 'inside';
  if (bubble.bottom - TOOLS_INSIDE_INSET <= g.viewport.bottom && bubble.bottom - TOOLS_INSIDE_INSET - tools.height >= g.viewport.top) return 'inside-low';
  return upInView ? 'above' : 'below';
}

function scrollViewport(el: HTMLElement): ToolsGeometry['viewport'] {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === 'auto' || overflowY === 'scroll') {
      const r = p.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    }
  }
  return { top: 0, bottom: window.innerHeight };
}

const box = (el: Element): Box | null => {
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1 ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right } : null;
};

function ink(el: Element): Box[] {
  if (el.getAttribute('data-chat-part') === 'tools') return [];
  const content = el.hasAttribute('data-chat-row') ? el.querySelector('[data-chat-part="content"]') : null;
  if (content) return [...content.children].flatMap((c) => ink(c));
  if (getComputedStyle(el).display === 'flex' && el.children.length) return [...el.children].flatMap((c) => ink(c));
  const b = box(el);
  return b ? [b] : [];
}

export function measureToolsPlacement(tools: HTMLElement): { placement: ToolsPlacement; offset: number } | null {
  const bubble = tools.parentElement;
  const row = tools.closest<HTMLElement>('[data-chat-row]');
  const content = bubble?.parentElement;
  if (!bubble || !row || !content || !tools.offsetWidth) return null;
  const mine = row.hasAttribute('data-mine');
  const time = bubble.querySelector<HTMLElement>(':scope > [data-chat-part="hover-time"]');
  const timeWidth = time && getComputedStyle(time).display !== 'none' ? time.offsetWidth + 8 : 0;
  const offset = TOOLS_GAP + (mine ? timeWidth : 0);
  const parts = [...content.children];
  const at = parts.indexOf(bubble);
  const r = row.getBoundingClientRect();
  const placement = chooseToolsPlacement({
    layout: row.closest('[data-chat-layout]')?.getAttribute('data-chat-layout') === 'bubbles' ? 'bubbles' : 'flat',
    mine,
    bubble: box(bubble) ?? { top: 0, bottom: 0, left: 0, right: 0 },
    bounds: { left: r.left, right: r.right },
    viewport: scrollViewport(row),
    tools: { width: tools.offsetWidth, height: tools.offsetHeight },
    above: [...parts.slice(0, at).flatMap((c) => ink(c)), ...(row.previousElementSibling ? ink(row.previousElementSibling) : [])],
    below: [...parts.slice(at + 1).flatMap((c) => ink(c)), ...(row.nextElementSibling ? ink(row.nextElementSibling) : [])],
    offset,
  });
  return { placement, offset };
}
