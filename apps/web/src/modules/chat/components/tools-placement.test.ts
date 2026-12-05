import { describe, expect, it } from 'vitest';
import { chooseToolsPlacement, TOOLS_INSIDE_INSET, type Box, type ToolsGeometry } from './tools-placement';

// a 736 px column at x 352..1088, a toolbar of 160 x 30; the viewport from 60 to 900
const geo = (over: Partial<ToolsGeometry>): ToolsGeometry => ({
  layout: 'bubbles',
  mine: false,
  bubble: { top: 400, bottom: 439, left: 420, right: 464 },
  bounds: { left: 352, right: 1088 },
  viewport: { top: 60, bottom: 900 },
  tools: { width: 160, height: 30 },
  above: [],
  below: [],
  offset: 6,
  ...over,
});
const at = (left: number, right: number, top: number, bottom: number): Box => ({ left, right, top, bottom });
const name = at(420, 560, 380, 398); // "Ola Nowak 10:16" right above an "ok" bubble

describe('chooseToolsPlacement (D70 hover toolbar)', () => {
  it('puts the toolbar beside a short bubble, away from the name and time', () => {
    expect(chooseToolsPlacement(geo({ above: [name] }))).toBe('beside');
    // mine: right-aligned, so the room is on the left
    expect(chooseToolsPlacement(geo({ mine: true, bubble: at(1020, 1064, 400, 439), above: [at(1030, 1064, 380, 398)] }))).toBe('beside');
  });

  it('keeps my grouped message hover time clear: the offset counts it', () => {
    const bubble = at(560, 610, 400, 439);
    expect(chooseToolsPlacement(geo({ mine: true, bubble, offset: 6 }))).toBe('beside');
    // with the time beside the bubble the toolbar would cross the row's left edge
    expect(chooseToolsPlacement(geo({ mine: true, bubble, offset: 60 }))).toBe('above');
  });

  it('lowers a beside toolbar to the last line when the bubble top is scrolled out of view', () => {
    expect(chooseToolsPlacement(geo({ bubble: at(420, 464, 40, 79) }))).toBe('beside-low');
  });

  it('a wide bubble gets it over its far top corner, clear of the name on the other side', () => {
    expect(chooseToolsPlacement(geo({ bubble: at(420, 1010, 400, 485), above: [name] }))).toBe('above');
    expect(chooseToolsPlacement(geo({ mine: true, bubble: at(480, 1064, 400, 485), above: [at(1030, 1064, 380, 398)] }))).toBe('above');
  });

  it('never raises it onto the name line or the message above: it goes under the bubble instead', () => {
    // no room beside (a narrow row) and the name line wider than the bubble
    const narrow = { bounds: { left: 352, right: 600 } };
    expect(chooseToolsPlacement(geo({ ...narrow, above: [name] }))).toBe('below');
    // a wide grouped bubble right under another wide one
    const bubble = at(420, 1010, 400, 485);
    expect(chooseToolsPlacement(geo({ bubble, above: [at(420, 1010, 330, 396)] }))).toBe('below');
  });

  it('flips under the bubble near the top of the scroll viewport', () => {
    expect(chooseToolsPlacement(geo({ bubble: at(420, 1010, 70, 155) }))).toBe('below');
  });

  describe('sandwiched between wide bubbles: only its own bubble under it', () => {
    // a wide bubble with wide grouped bubbles right above and under it (4 px apart)
    const bubble = at(420, 1010, 400, 485);
    const prev = at(420, 1010, 330, 396);
    const next = at(420, 1010, 489, 560);

    it("others' message: inside its own far top corner, not over the bubble above or below", () => {
      expect(chooseToolsPlacement(geo({ bubble, above: [prev], below: [next] }))).toBe('inside');
      // a name line in the way above counts the same as a bubble
      expect(chooseToolsPlacement(geo({ bubble, above: [at(860, 1010, 380, 398)], below: [next] }))).toBe('inside');
    });

    it('my message: the same (appearance.css puts it in the left corner)', () => {
      const mine = at(480, 1064, 400, 485);
      expect(chooseToolsPlacement(geo({ mine: true, bubble: mine, above: [at(480, 1064, 330, 396)], below: [at(480, 1064, 489, 560)] }))).toBe('inside');
    });

    it('the toolbar stays inside its own bubble, clear of both neighbours', () => {
      // what appearance.css draws for `inside`: inset 4 px from the bubble's top and far edge
      const top = bubble.top + TOOLS_INSIDE_INSET;
      const drawn = at(bubble.right - TOOLS_INSIDE_INSET - 160, bubble.right - TOOLS_INSIDE_INSET, top, top + 30);
      expect(drawn.top).toBeGreaterThan(prev.bottom);
      expect(drawn.bottom).toBeLessThan(next.top);
      expect(drawn.left).toBeGreaterThanOrEqual(bubble.left);
    });

    it('with its top scrolled out of view it sits in its own far bottom corner', () => {
      expect(chooseToolsPlacement(geo({ bubble: at(420, 1010, 40, 155), below: [at(420, 1010, 159, 230)] }))).toBe('inside-low');
      expect(chooseToolsPlacement(geo({ mine: true, bubble: at(480, 1064, 40, 155), below: [at(480, 1064, 159, 230)] }))).toBe('inside-low');
    });

    it('near the top of the viewport with the message under it in the way, still inside', () => {
      expect(chooseToolsPlacement(geo({ bubble: at(420, 1010, 70, 155), below: [at(420, 1010, 159, 230)] }))).toBe('inside');
    });

    it('a neighbour on one side only keeps the outside placements', () => {
      expect(chooseToolsPlacement(geo({ bubble, above: [prev] }))).toBe('below');
      expect(chooseToolsPlacement(geo({ bubble, below: [next] }))).toBe('above');
      // short neighbours that do not reach the far corner do not count
      expect(chooseToolsPlacement(geo({ bubble, above: [at(420, 470, 357, 396)], below: [at(420, 470, 489, 528)] }))).toBe('above');
    });
  });

  describe('flat layout', () => {
    // the text block spans the column; the corner toolbar is raised 22 px over it, 8 px past its right edge
    const flat = (over: Partial<ToolsGeometry>) => geo({ layout: 'flat', bubble: at(400, 1088, 400, 423), ...over });

    it('keeps its top right corner over an empty line or a short message above', () => {
      expect(chooseToolsPlacement(flat({}))).toBe('corner');
      expect(chooseToolsPlacement(flat({ above: [at(400, 520, 380, 396)] }))).toBe('corner');
      expect(chooseToolsPlacement(flat({ mine: true, above: [at(400, 520, 380, 396)] }))).toBe('corner');
      // a wide message under it never matters: the corner toolbar only rises
      expect(chooseToolsPlacement(flat({ below: [at(400, 1088, 427, 450)] }))).toBe('corner');
    });

    it('sandwiched between wide messages it drops inside its own text, for mine and others', () => {
      const above = [at(400, 1088, 357, 396)];
      const below = [at(400, 1088, 427, 450)];
      expect(chooseToolsPlacement(flat({ above, below }))).toBe('inside');
      expect(chooseToolsPlacement(flat({ mine: true, above, below }))).toBe('inside');
      // a long name line reaching the corner counts too
      expect(chooseToolsPlacement(flat({ above: [at(400, 1080, 380, 396)] }))).toBe('inside');
    });
  });
});
