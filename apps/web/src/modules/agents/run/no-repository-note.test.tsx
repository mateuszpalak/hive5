import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { setLocalePreference } from '@/lib/i18n';
import { NoRepositoryNote } from './NoRepositoryNote';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')) }));

afterEach(() => {
  cleanup();
  setLocalePreference('en');
});

describe('no repository note (PLQ-671)', () => {
  it('stays hidden unless the server says the run has no repository', () => {
    render(
      <>
        <NoRepositoryNote show={false} />
        <NoRepositoryNote show={undefined} />
      </>,
    );
    expect(screen.queryByTestId('run-no-repository')).toBeNull();
  });

  it('explains why and how to get a repository, in English and Polish', () => {
    setLocalePreference('en');
    render(<NoRepositoryNote show />);
    expect(screen.getByTestId('run-no-repository').textContent).toBe(
      'No repository: this run is not part of a project task, so the agent works in its own scratch folder. Assign a task in a project, or choose the repository in the message composer, to work in a repository.',
    );
    cleanup();
    setLocalePreference('pl');
    render(<NoRepositoryNote show />);
    expect(screen.getByTestId('run-no-repository').textContent).toContain('Bez repozytorium: ten przebieg nie należy do zadania w projekcie');
  });
});
