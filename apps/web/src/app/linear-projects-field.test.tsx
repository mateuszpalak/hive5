import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ get: vi.fn(), onChange: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { get: h.get }, ApiError: class extends Error {} }));
vi.mock('./session', () => ({ useSession: () => ({ org: { id: 'o1' } }) }));

import type { Project } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';
import { LinearProjectsField } from './LinearProjectsField';
import { draftOf, projectPatch } from './project-draft';

const listed = (n: number) => ({ projects: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `Project ${i}`, closed: i === n - 1 })), problem: null, message: null });
const show = (chosen: string[], connected = true) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LinearProjectsField chosen={chosen} onChange={h.onChange} connected={connected} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  setLocalePreference('en');
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('choosing Linear projects (PLQ-989, D234)', () => {
  it('ticks and unticks projects and keeps a chosen one that Linear no longer lists', async () => {
    h.get.mockResolvedValue(listed(2));
    show(['p0', 'gone']);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Project 1/ }));
    expect(h.onChange).toHaveBeenLastCalledWith(['p0', 'gone', 'p1']);
    fireEvent.click(screen.getByRole('checkbox', { name: 'A project that is no longer in the list' }));
    expect(h.onChange).toHaveBeenLastCalledWith(['p0']);
    expect(screen.queryByLabelText('Search Linear projects')).toBeNull();
  });

  it('a long list can be searched', async () => {
    h.get.mockResolvedValue(listed(12));
    show([]);
    fireEvent.change(await screen.findByLabelText('Search Linear projects'), { target: { value: 'project 7' } });
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  });

  it('says what to do when the list cannot be shown', async () => {
    show([], false);
    expect(screen.getByText(/Connect Linear first/)).toBeTruthy();
    expect(h.get).not.toHaveBeenCalled();
    cleanup();
    h.get.mockResolvedValue({ projects: [], problem: 'outdated', message: null });
    show(['p0']);
    expect(await screen.findByText(/Update the Linear app/)).toBeTruthy();
    expect(screen.getByText('Projects chosen: 1')).toBeTruthy();
    cleanup();
    h.get.mockResolvedValue({ projects: [], problem: 'failed', message: 'Linear rejected the API key' });
    show([]);
    expect(await screen.findByText('Linear rejected the API key')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('replaces the older single project setting on the first change', () => {
    const project = { id: 'p', name: 'P', description: '', settings: { linearProjectId: 'old' } } as unknown as Project;
    const draft = draftOf(project);
    expect(draft.linearProjects).toEqual(['old']);
    expect(projectPatch(project, draft)).toEqual({});
    expect(projectPatch(project, { ...draft, linearProjects: ['old', 'new'] })).toEqual({ settings: { linearProjectIds: ['old', 'new'], linearProjectId: '' } });
  });
});
