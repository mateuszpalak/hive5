import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useBreadcrumbTail, useBreadcrumbTailLabel } from './breadcrumb';

afterEach(cleanup);

function Page({ name }: { name: string | null }) {
  useBreadcrumbTail(name);
  return null;
}

function Crumb() {
  return <span data-testid="tail">{useBreadcrumbTailLabel() ?? '-'}</span>;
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
});
