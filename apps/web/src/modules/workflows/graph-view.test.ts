import { describe, expect, it } from 'vitest';
import { fitPaddings, fitViewport, MINIMAP_SIZE } from './graph-view';

/** Where `bounds` lands on screen for a viewport. */
function onScreen(bounds: { x: number; y: number; width: number; height: number }, vp: { x: number; y: number; zoom: number }) {
  return { left: bounds.x * vp.zoom + vp.x, top: bounds.y * vp.zoom + vp.y, right: (bounds.x + bounds.width) * vp.zoom + vp.x, bottom: (bounds.y + bounds.height) * vp.zoom + vp.y };
}

const minimapBox = (size: { width: number; height: number }) => ({ left: size.width - 15 - MINIMAP_SIZE.width, top: size.height - 15 - MINIMAP_SIZE.height });
const controlsBox = (size: { height: number }) => ({ right: 15 + 26, top: size.height - 15 - 4 * 27 });

describe('fitting the graph clear of the overlays', () => {
  const opts = { minimap: true, controlButtons: 4 };

  it('keeps padding in pixels (xyflow 13 reads a plain number as px, so 0.2 meant none)', () => {
    for (const p of fitPaddings(opts)) for (const side of [p.top, p.right, p.bottom, p.left]) expect(side).toBeGreaterThanOrEqual(16);
  });

  type Case = [string, { x: number; y: number; width: number; height: number }, { width: number; height: number }];
  const cases: Case[] = [
    ['a tall graph at 1440x900', { x: 0, y: 0, width: 840, height: 1000 }, { width: 976, height: 776 }],
    ['a wide graph at 1280x800', { x: 0, y: 0, width: 1440, height: 460 }, { width: 816, height: 676 }],
    ['a square graph', { x: -200, y: -100, width: 900, height: 900 }, { width: 900, height: 700 }],
  ];
  for (const [name, bounds, size] of cases) {
    it(`puts no step under the minimap or the controls: ${name}`, () => {
      const box = onScreen(bounds, fitViewport(bounds, size, opts));
      const map = minimapBox(size);
      const controls = controlsBox(size);
      const underMap = box.right > map.left && box.bottom > map.top;
      const underControls = box.left < controls.right && box.bottom > controls.top;
      expect(underMap).toBe(false);
      expect(underControls).toBe(false);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(size.width);
      expect(box.bottom).toBeLessThanOrEqual(size.height);
    });
  }

  it('takes the layout that leaves the graph bigger', () => {
    const wide = { x: 0, y: 0, width: 1440, height: 460 };
    const size = { width: 816, height: 676 };
    const vp = fitViewport(wide, size, opts);
    // a wide graph fits above the overlays: a side column would shrink it more
    const [above, between] = fitPaddings(opts);
    expect(vp.zoom).toBeCloseTo((size.width - above!.left - above!.right) / wide.width, 2);
    expect(vp.zoom).toBeGreaterThan((size.width - between!.left - between!.right) / wide.width);
  });

  it('without the minimap only the controls are kept clear', () => {
    const [above] = fitPaddings({ minimap: false, controlButtons: 3 });
    const [withMap] = fitPaddings(opts);
    expect(above!.bottom).toBeLessThan(withMap!.bottom);
  });
});
