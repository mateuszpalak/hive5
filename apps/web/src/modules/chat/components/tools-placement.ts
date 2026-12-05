/**
 * Where the hover toolbar of a message (react, reply in thread, "…") floats in the bubbles layout
 * (D70, DESIGN.md "Chat appearance"). It must never cover the sender's name and time or the
 * bubble's text, so it goes, in this order:
 *
 * - `beside`: next to the bubble on the side away from the name (right of others' bubbles, left of
 *   mine), level with its first line, when the row has room for it there;
 * - `beside-low`: the same, level with the bubble's last line, when its top is scrolled out of view;
 * - `above`: over the bubble's top edge at its far corner (its lower edge only on the bubble's
 *   padding), when that clears the name line, the message above and the top of the scroll viewport;
 * - `below`: under the bubble's bottom edge at the far corner, when that clears what is under it;
 * - otherwise `above` while it is in view (else `below`).
 *
 * The geometry is measured when the pointer enters the row or something in it gets focus; the
 * result goes on the toolbar as `data-placement` (and the gap as `--chat-tools-offset`), and
 * `appearance.css` places it. The flat layout keeps its corner toolbar.
 */
export type ToolsPlacement = 'beside' | 'beside-low' | 'above' | 'below';

export interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface ToolsGeometry {
  /** my own message: right-aligned, so "beside" is on the left */
  mine: boolean;
  bubble: Box;
  /** the row's edges: the toolbar never leaves them */
  bounds: { left: number; right: number };
  /** the visible part of the scroll viewport */
  viewport: { top: number; bottom: number };
  tools: { width: number; height: number };
  /** what is drawn right above the bubble: its name / time line, the message before it */
  above: Box[];
  /** what is drawn right under it: reactions, cards, the message after it */
  below: Box[];
  /** the gap between the bubble and a toolbar beside it (wider when my hover time sits there) */
  offset: number;
}

/** how far a raised (or lowered) toolbar reaches into the bubble's padding, never to its text */
export const TOOLS_PADDING_OVERLAP = 4;
/** inset of a toolbar beside the bubble from its top (or bottom) edge */
export const TOOLS_BESIDE_INSET = 4;
/** the gap between the bubble and a toolbar beside it */
export const TOOLS_GAP = 6;
/** the space kept between the toolbar and the row edge or anything it must not cover */
const CLEARANCE = 2;

const hits = (a: Box, boxes: Box[]) => boxes.some((b) => a.left < b.right + CLEARANCE && a.right > b.left - CLEARANCE && a.top < b.bottom + CLEARANCE && a.bottom > b.top - CLEARANCE);

export function chooseToolsPlacement(g: ToolsGeometry): ToolsPlacement {
  const { bubble, tools } = g;
  const besideFits = g.mine ? bubble.left - g.offset - tools.width >= g.bounds.left + CLEARANCE : bubble.right + g.offset + tools.width <= g.bounds.right - CLEARANCE;
  if (besideFits) return bubble.top + TOOLS_BESIDE_INSET >= g.viewport.top ? 'beside' : 'beside-low';
  // at the far corner: [right - width, right] for others, [left, left + width] for mine
  const x = g.mine ? { left: bubble.left, right: bubble.left + tools.width } : { left: bubble.right - tools.width, right: bubble.right };
  const up = { ...x, top: bubble.top + TOOLS_PADDING_OVERLAP - tools.height, bottom: bubble.top + TOOLS_PADDING_OVERLAP };
  const down = { ...x, top: bubble.bottom - TOOLS_PADDING_OVERLAP, bottom: bubble.bottom - TOOLS_PADDING_OVERLAP + tools.height };
  const upInView = up.top >= g.viewport.top;
  if (upInView && !hits(up, g.above)) return 'above';
  if (down.bottom <= g.viewport.bottom && !hits(down, g.below)) return 'below';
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

/**
 * What an element visibly draws: a flex line (the name / time line, the reactions) by its items,
 * since the line itself spans the whole column; a row by the parts of its content (and its own ink).
 */
function ink(el: Element): Box[] {
  if (el.getAttribute('data-chat-part') === 'tools') return [];
  const content = el.hasAttribute('data-chat-row') ? el.querySelector('[data-chat-part="content"]') : null;
  if (content) return [...content.children].flatMap((c) => ink(c));
  if (getComputedStyle(el).display === 'flex' && el.children.length) return [...el.children].flatMap((c) => ink(c));
  const b = box(el);
  return b ? [b] : [];
}

/** Measures a toolbar sitting in a bubble; null when it is not laid out (touch screens hide it). */
export function measureToolsPlacement(tools: HTMLElement): { placement: ToolsPlacement; offset: number } | null {
  const bubble = tools.parentElement;
  const row = tools.closest<HTMLElement>('[data-chat-row]');
  const content = bubble?.parentElement;
  if (!bubble || !row || !content || !tools.offsetWidth) return null;
  const mine = row.hasAttribute('data-mine');
  // my grouped message shows its time on hover left of the bubble: the toolbar goes past it
  const time = bubble.querySelector<HTMLElement>(':scope > [data-chat-part="hover-time"]');
  const timeWidth = time && getComputedStyle(time).display !== 'none' ? time.offsetWidth + 8 : 0;
  const offset = TOOLS_GAP + (mine ? timeWidth : 0);
  const parts = [...content.children];
  const at = parts.indexOf(bubble);
  const r = row.getBoundingClientRect();
  const placement = chooseToolsPlacement({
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
