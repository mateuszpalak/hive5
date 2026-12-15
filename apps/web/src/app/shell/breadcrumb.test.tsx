import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { segmentLabel, useBreadcrumbTail, useBreadcrumbTrail, type BreadcrumbInput } from './breadcrumb';

afterEach(cleanup);

function Page({ name }: { name: string | null }) {
  useBreadcrumbTail(name);
  return null;
}

function Trail({ segments }: { segments: BreadcrumbInput[] }) {
  useBreadcrumbTail(...segments);
  return null;
}

function Crumb() {
  const trail = useBreadcrumbTrail();
  return <span data-testid="tail">{trail ? trail.map(segmentLabel).join(' / ') || '(section)' : '-'}</span>;
}

describe('page breadcrumb tail', () => {
  it('shows the name a detail page gives and drops it when the page goes away', () => {
    const view = render(
      <>
        <Crumb />
        <Page name="Code Reviewer" />
      </>,
    );
    expect(screen.getByTestId('tail').textContent).toBe('Code Reviewer');
    view.rerender(
      <>
        <Crumb />
        <Page name={null} />
      </>,
    );
    expect(screen.getByTestId('tail').textContent).toBe('-');
    view.rerender(
      <>
        <Crumb />
        <Page name="Release" />
      </>,
    );
    expect(screen.getByTestId('tail').textContent).toBe('Release');
    view.rerender(<Crumb />);
    expect(screen.getByTestId('tail').textContent).toBe('-');
  });

  it('shows every segment of a longer trail and waits until all of them are known', () => {
    const view = render(
      <>
        <Crumb />
        <Trail segments={[{ label: 'Code Reviewer', to: '/agents/a1' }, undefined]} />
      </>,
    );
    expect(screen.getByTestId('tail').textContent).toBe('-');
    view.rerender(
      <>
        <Crumb />
        <Trail segments={[{ label: 'Code Reviewer', to: '/agents/a1' }, 'Edit']} />
      </>,
    );
    expect(screen.getByTestId('tail').textContent).toBe('Code Reviewer / Edit');
  });

  it('lets a page end the trail at the section', () => {
    render(
      <>
        <Crumb />
        <Trail segments={[]} />
      </>,
    );
    expect(screen.getByTestId('tail').textContent).toBe('(section)');
  });
});
