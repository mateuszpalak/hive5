import { describe, expect, it } from 'vitest';
import { chooseToolsPlacement, type Box, type ToolsGeometry } from './tools-placement';

// a 736 px column at x 352..1088, a toolbar of 160 x 30; the viewport from 60 to 900
const geo = (over: Partial<ToolsGeometry>): ToolsGeometry => ({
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

  it('with no clear side at all it stays above while in view', () => {
    const bubble = at(420, 1010, 400, 485);
    expect(chooseToolsPlacement(geo({ bubble, above: [at(420, 1010, 330, 396)], below: [at(420, 1010, 489, 560)] }))).toBe('above');
    expect(chooseToolsPlacement(geo({ bubble: at(420, 1010, 70, 155), below: [at(420, 1010, 159, 230)] }))).toBe('below');
  });
});
