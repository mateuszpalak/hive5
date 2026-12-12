import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProjectRepo } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';
import type { RepoCloneSignal } from '@/shell';

const cloneRepo = vi.fn();
const cancelClone = vi.fn();
const pickFolder = vi.fn();
const success = vi.fn();
let emit: (s: RepoCloneSignal) => void = () => {};

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  platform: {
    core: {
      available: true,
      cloneRepo: (...a: unknown[]) => cloneRepo(...a),
      cancelClone: (...a: unknown[]) => cancelClone(...a),
      pickFolder: (...a: unknown[]) => pickFolder(...a),
      onRepoClone: (h: (s: RepoCloneSignal) => void) => {
        emit = h;
        return Promise.resolve(() => {});
      },
    },
  },
}));
vi.mock('@/ui', async () => ({ ...(await vi.importActual<object>('@/ui')), toast: { success: (...a: unknown[]) => success(...a), error: vi.fn() } }));

const { canClone, CloneControls, nextCloneState, useRepoClones } = await import('./CloneRepo');
const { cloneTarget, cloneUrl, joinFolder } = await import('./repo-clone');

const repo = (over: Partial<ProjectRepo>): ProjectRepo =>
  ({ id: 'r1', slug: 'api', sourceKind: 'github', source: 'acme/api', githubRepo: 'acme/api', defaultBranch: 'main', ...over }) as ProjectRepo;

function Harness({ save }: { save: (repoId: string, path: string) => Promise<void> }) {
  const clones = useRepoClones(save);
  const target = cloneTarget('shop', repo({}))!;
  return <CloneControls target={target} label="API" state={clones.states['r1']} onStart={clones.start} onCancel={clones.cancel} onDismiss={clones.dismiss} />;
}

beforeEach(() => {
  setLocalePreference('en');
  cloneRepo.mockResolvedValue({ cloneId: 'clone_1', dir: '/home/ala/Hive5/shop/api' });
  cancelClone.mockResolvedValue(true);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setLocalePreference('pl');
});

describe('clone addresses and folders (PLQ-669)', () => {
  it('clones only GitHub and https / ssh addresses, never local paths or credentials', () => {
    expect(cloneUrl(repo({}))).toBe('https://github.com/acme/api.git');
    expect(cloneUrl(repo({ sourceKind: 'github', githubRepo: null }))).toBeNull();
    expect(cloneUrl(repo({ sourceKind: 'url', source: 'git@gitlab.com:acme/api.git' }))).toBe('git@gitlab.com:acme/api.git');
    expect(cloneUrl(repo({ sourceKind: 'url', source: 'ssh://git@host/acme/api' }))).toBe('ssh://git@host/acme/api');
    expect(cloneUrl(repo({ sourceKind: 'url', source: 'https://gitlab.com/acme/api.git' }))).toBe('https://gitlab.com/acme/api.git');
    expect(cloneUrl(repo({ sourceKind: 'url', source: 'https://bob:token@gitlab.com/acme/api.git' }))).toBeNull();
    expect(cloneUrl(repo({ sourceKind: 'url', source: 'file:///srv/api.git' }))).toBeNull();
    expect(cloneUrl(repo({ sourceKind: 'path', source: '/srv/api' }))).toBeNull();
    expect(cloneTarget('shop', repo({}))).toEqual({ repoId: 'r1', url: 'https://github.com/acme/api.git', branch: 'main', slug: 'api', relativeDir: 'shop/api' });
  });

  it('joins a chosen folder with the separator it uses', () => {
    expect(joinFolder('/home/ala/code/', 'api')).toBe('/home/ala/code/api');
    expect(joinFolder('C:\\Users\\ala\\code', 'api')).toBe('C:\\Users\\ala\\code\\api');
    expect(joinFolder('/', 'api')).toBe('/api');
  });

  it('shows the button only for a Hive5 Core that announces repo-clone', () => {
    expect(canClone({ capabilities: ['review-git', 'repo-clone'] })).toBe(true);
    expect(canClone({ capabilities: ['review-git'] })).toBe(false);
    expect(canClone({})).toBe(false);
    expect(canClone(null)).toBe(false);
  });

  it('ignores signals of clones it did not start', () => {
    const progress: RepoCloneSignal = { kind: 'progress', data: { cloneId: 'c2', repoId: 'r1', phase: 'receiving', percent: 5 } };
    expect(nextCloneState(undefined, progress)).toBeUndefined();
    expect(nextCloneState({ status: 'running', cloneId: 'c1', dir: null, phase: 'starting', percent: null }, progress)).toBeUndefined();
  });
});

describe('Clone to this device', () => {
  it('clones into <project>/<repo>, shows progress and saves the path', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<Harness save={save} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clone to this device' }));
    expect(cloneRepo).toHaveBeenCalledWith({ repoId: 'r1', url: 'https://github.com/acme/api.git', dir: 'shop/api', branch: 'main' });
    await waitFor(() => expect(screen.getByText('Cloning into /home/ala/Hive5/shop/api')).toBeTruthy());
    act(() => emit({ kind: 'progress', data: { cloneId: 'clone_1', repoId: 'r1', phase: 'receiving', percent: 42 } }));
    expect(screen.getByText('Receiving objects: 42%')).toBeTruthy();
    act(() => emit({ kind: 'done', data: { cloneId: 'clone_1', repoId: 'r1', ok: true, path: '/home/ala/Hive5/shop/api' } }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('r1', '/home/ala/Hive5/shop/api'));
    await waitFor(() => expect(success).toHaveBeenCalledWith('Cloned to /home/ala/Hive5/shop/api'));
    expect(screen.getByRole('button', { name: 'Clone to this device' })).toBeTruthy();
  });

  it('explains missing git credentials and can be cancelled', async () => {
    render(<Harness save={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clone to this device' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(cancelClone).toHaveBeenCalledWith('clone_1');
    act(() => emit({ kind: 'done', data: { cloneId: 'clone_1', repoId: 'r1', ok: false, code: 'cancelled', message: 'The clone was cancelled' } }));
    expect(screen.getByRole('button', { name: 'Clone to this device' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Clone to this device' }));
    act(() =>
      emit({ kind: 'done', data: { cloneId: 'clone_1', repoId: 'r1', ok: false, code: 'no_access', message: "fatal: could not read Username for 'https://github.com'" } }),
    );
    expect(screen.getByText(/gh auth login or an SSH key/)).toBeTruthy();
    expect(screen.getByText("git: fatal: could not read Username for 'https://github.com'")).toBeTruthy();
  });

  it('clones into a chosen folder', async () => {
    pickFolder.mockResolvedValue('/srv/code');
    render(<Harness save={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clone into another folder' }));
    await waitFor(() => expect(cloneRepo).toHaveBeenCalledWith({ repoId: 'r1', url: 'https://github.com/acme/api.git', dir: '/srv/code/api', branch: 'main' }));
  });
});
