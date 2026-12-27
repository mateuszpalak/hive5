import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseDeviceWorkspace, type DeviceReviewRequest, type Id, type RunnerJob } from '@hive/contracts';
import type { FakeDevicesOptions, PreparedWorkspace } from '../../../../test/fake-device.ts';
import { ReviewGit } from '../review-git.ts';
import { reviewMirrorDir } from '../workspace-git.ts';

const COMMIT_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

export const testGit = (args: string[], cwd: string): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...COMMIT_ENV } }).trim();

const local = new ReviewGit();

export const deviceMirror = (cwd: string): string => reviewMirrorDir(join(tmpdir(), 'hive-review-git'), realpathSync(cwd));

export const deviceCwd = (workspace: string): string => parseDeviceWorkspace(workspace)!.cwd;

export async function answerReviewRequest(req: DeviceReviewRequest, daemon: { ignoresParent: boolean } = { ignoresParent: false }): Promise<unknown> {
  const { cwd } = req;
  switch (req.op) {
    case 'snapshot':
      return local.snapshot(cwd);
    case 'commit':
      return { sha: await local.commit(cwd, req) };
    case 'updateRef':
      await local.updateRef(cwd, req.ref, req.sha);
      return {};
    case 'deleteRef':
      await local.deleteRef(cwd, req.ref);
      return {};
    case 'branch': {
      const branch = await local.branchOf(cwd);
      return branch ? { branch } : {};
    }
    case 'tree':
      return { tree: await local.treeOf(cwd, req.commit) };
    case 'hasCommit':
      return { exists: await local.hasCommit(cwd, req.sha) };
    case 'files':
      return { files: await local.files(cwd, req.from, req.to) };
    case 'patches':
      return {
        patches: req.paths.map((p) => ({
          path: p.path,
          patch: testGit(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-M', '-U3', req.from, req.to, '--', ...(p.oldPath ? [p.oldPath] : []), p.path], deviceMirror(cwd)),
        })),
      };
    case 'commitToBranch': {
      if (!daemon.ignoresParent) return local.commitToBranch(cwd, req);
      const { sha, branch } = await local.commitToBranch(cwd, { tree: req.tree, message: req.message });
      return { sha, branch };
    }
    case 'push':
      testGit(['push', '-q', 'origin', `refs/heads/${req.branch}:refs/heads/${req.branch}`], cwd);
      return {};
    case 'origin': {
      const url = testGit(['remote', 'get-url', 'origin'], cwd);
      return url ? { url } : {};
    }
  }
}

export async function snapshotBeforeTurn(cwd: string, runId: Id): Promise<{ commit: string; head: string }> {
  const snap = await local.snapshot(cwd);
  const commit = await local.commit(cwd, { tree: snap.tree, parent: snap.head, message: 'Hive5: state before the agent turn', ref: `refs/hive/runs/${runId}` });
  return { commit, head: snap.head };
}

export function devicesWithRepository(input: { root: string; repo: string; branchOf: (taskId: Id) => string }): Required<Pick<FakeDevicesOptions, 'prepare' | 'reviewGit'>> {
  const checkout = async (job: RunnerJob, deviceId: Id): Promise<{ cwd: string; branch: string }> => {
    const branch = job.taskId ? input.branchOf(job.taskId) : `hive/run-${job.runId.slice(0, 8)}`;
    const cwd = join(input.root, 'devices', deviceId, job.taskId ?? job.runId);
    if (!existsSync(cwd)) {
      await mkdir(dirname(cwd), { recursive: true });
      testGit(['clone', '-q', input.repo, cwd], input.root);
      testGit(['checkout', '-q', '-b', branch], cwd);
    }
    return { cwd, branch };
  };
  return {
    prepare: async (job, deviceId): Promise<PreparedWorkspace | null> => {
      if (job.workspace !== 'task_worktree') return null;
      const { cwd, branch } = await checkout(job, deviceId);
      return { cwd, snapshot: { cwd, branch, ...(await snapshotBeforeTurn(cwd, job.runId)) } };
    },
    reviewGit: (request) => answerReviewRequest(request),
  };
}
