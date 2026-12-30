import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/platform', () => ({ platform: { openExternal: vi.fn() } }));

import { splitCollapsibleSections } from './collapsible-sections';
import { Markdown } from './Markdown';

afterEach(cleanup);

const section = (title: string, body: string) => ({ kind: 'section', title, body });
const text = (value: string) => ({ kind: 'text', text: value });

describe('collapsible sections of Linear (PLQ-967)', () => {
  it.each(['+++', '>>>'])('splits a section opened and closed with %s', (mark) => {
    expect(splitCollapsibleSections(`Before\n\n${mark} ## Details\n\n- one\n${mark}\nAfter`)).toEqual([text('Before\n'), section('Details', '\n- one'), text('After')]);
  });

  it('keeps a section inside another one in its body', () => {
    expect(splitCollapsibleSections('+++ Outer\n+++ Inner\na\n+++\nb\n+++')).toEqual([section('Outer', '+++ Inner\na\n+++\nb')]);
  });

  it('leaves alone what is not a whole section: no closing line, a lone marker, a quote, code', () => {
    for (const md of ['+++ Never closed\ntext', 'text\n+++', '>>> a nested quote', '```\n+++ in code\n+++\n```', 'a +++ b']) {
      expect(splitCollapsibleSections(md)).toEqual([text(md)]);
    }
  });

  it('does not close a section on a marker inside code', () => {
    expect(splitCollapsibleSections('+++ Log\n```\n+++\n```\n+++')).toEqual([section('Log', '```\n+++\n```')]);
  });

  it('shows a closed section that opens on its title, without the markers', () => {
    const { container } = render(<Markdown>{'+++ Technical **details**\n\nPlease run `npm test`\n\n+++ Inner\nDeep\n+++\n\n+++'}</Markdown>);
    expect(container.textContent).not.toContain('+++');
    const outer = container.querySelector('details')!;
    expect(outer.open).toBe(false);
    fireEvent.click(screen.getByText('details'));
    expect(outer.open).toBe(true);
    expect(outer.querySelector('details')?.textContent).toBe('InnerDeep');
  });
});
