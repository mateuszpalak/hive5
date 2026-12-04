import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { PageHeader } from './Card';
import { PAGE_WIDTH } from './page-width';

afterEach(cleanup);

/** docs/DESIGN.md "Page header": title + one line + the main action, flat, on the content's left edge. */
describe('PageHeader', () => {
  it('draws the title, one muted line and the actions, with no icon tile and no band', () => {
    render(<PageHeader title="Agents" description="Your team" actions={<button type="button">New agent</button>} />);
    const header = document.querySelector('[data-page-header]') as HTMLElement;
    expect(screen.getByRole('heading', { level: 1, name: 'Agents' })).toBeTruthy();
    expect(screen.getByText('Your team').className).toContain('text-muted');
    expect(screen.getByRole('button', { name: 'New agent' })).toBeTruthy();
    // flat on the content plane: no surface fill, no border, no icon tile
    expect(header.outerHTML).not.toMatch(/bg-surface|border-b|bg-accent-soft/);
    expect(header.querySelector('svg')).toBeNull();
  });

  it('shares the content max width, with the side padding inside it (default wide)', () => {
    const { rerender } = render(<PageHeader title="Agents" />);
    const row = () => (document.querySelector('[data-page-header]') as HTMLElement).firstElementChild as HTMLElement;
    expect(row().className).toContain(PAGE_WIDTH.wide);
    expect(row().className).toContain('mx-auto');
    expect(row().className).toContain('px-4');
    rerender(<PageHeader title="Settings" width="narrow" />);
    expect(row().className).toContain(PAGE_WIDTH.narrow);
  });

  it('puts a back link before the title on a detail page', () => {
    render(
      <PageHeader
        title="Nightly report"
        back={
          <a href="/automations" aria-label="Back to the list">
            ←
          </a>
        }
      />,
    );
    const back = screen.getByRole('link', { name: 'Back to the list' });
    const title = screen.getByRole('heading', { level: 1 });
    expect(back.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
