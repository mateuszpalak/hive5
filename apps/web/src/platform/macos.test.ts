import { afterEach, describe, expect, it } from 'vitest';
import { isMacUserAgent, titleBarPressTarget, windowTopDragTarget } from './macos';

function at(el: Element, top: number) {
  el.getBoundingClientRect = () => ({ top, left: 0, right: 0, bottom: top + 48, width: 0, height: 48, x: 0, y: top, toJSON: () => ({}) });
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('macOS window chrome', () => {
  it('recognises macOS but not iOS user agents', () => {
    expect(isMacUserAgent({ platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' })).toBe(true);
    expect(isMacUserAgent({ platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' })).toBe(false);
    expect(isMacUserAgent({ platform: 'iPhone', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' })).toBe(false);
  });

  it('drags by a header at the top edge of the window, never by its buttons', () => {
    document.body.innerHTML = '<main><header><h1>Kanał</h1><button><svg></svg></button></header></main>';
    const header = document.querySelector('header')!;
    at(header, 0);
    expect(windowTopDragTarget(document.querySelector('h1'))).toBe(header);
    expect(windowTopDragTarget(document.querySelector('button'))).toBeNull();
    expect(windowTopDragTarget(document.querySelector('svg'))).toBeNull();
  });

  it('ignores headers further down and inside dialogs', () => {
    document.body.innerHTML = '<div data-page-header><h1>A</h1></div><div role="dialog"><header><h2>B</h2></header></div>';
    const page = document.querySelector<HTMLElement>('[data-page-header]')!;
    at(page, 64);
    at(document.querySelector('header')!, 0);
    expect(windowTopDragTarget(document.querySelector('h1'))).toBeNull();
    expect(windowTopDragTarget(document.querySelector('h2'))).toBeNull();
    at(page, 0);
    expect(windowTopDragTarget(document.querySelector('h1'))).toBe(page);
  });

  it('drags by any plain surface in the title bar strip, such as the sign-in page', () => {
    document.body.innerHTML = '<div id="page"><main><h1>Sign in</h1><input /><a href="#">x</a></main><div data-tauri-drag-region></div></div>';
    const page = document.getElementById('page');
    expect(titleBarPressTarget(page, 10, 40)).toBe(true);
    expect(titleBarPressTarget(document.querySelector('h1'), 39, 40)).toBe(true);
    expect(titleBarPressTarget(document.querySelector('h1'), 40, 40)).toBe(false);
    expect(titleBarPressTarget(document.querySelector('input'), 10, 40)).toBe(false);
    expect(titleBarPressTarget(document.querySelector('a'), 10, 40)).toBe(false);
    expect(titleBarPressTarget(document.querySelector('[data-tauri-drag-region]'), 10, 40)).toBe(false);
    expect(titleBarPressTarget(page, 10, 0)).toBe(false);
  });
});
