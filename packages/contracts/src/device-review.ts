import { z } from 'zod';
import type { ResultFileChange } from './result-review.ts';

/**
 * PLQ-572 (D60 option i1; D28, D52, D57): result reviews of runs on devices.
 *
 * A device run's worktree stays on the device. Hive5 Core takes the snapshot before the run
 * (`run.snapshot` on `/ws/runner`, feature `result_snapshots`) and does every git operation of the
 * review there when the server asks (`review.git` → `review.git.result`; the daemon method
 * `review.git` does the same for local clients). The server keeps the review rows and shows them
 * exactly like a server run's; only the git calls go over the wire.
 *
 * What the device sends is untrusted data: every answer is checked with the schemas below
 * (shapes, sizes, sha / ref / path formats) and bounded the same way as a server diff
 * (`DEVICE_REVIEW_LIMITS`). docs/HIVE5-CORE.md §10.8.
 */

export const DEVICE_REVIEW_LIMITS = {
  /** files a diff lists at most (same as a server review) */
  files: 300,
  /** a file's patch above this has no hunks (`tooLarge`) */
  filePatchBytes: 256 * 1024,
  /** patch text of a whole diff (`truncated` beyond it) */
  totalPatchBytes: 2 * 1024 * 1024,
  /** serialized patch text in one `patches` answer (the websocket takes 1 MiB a message) */
  pageBytes: 640 * 1024,
  pathChars: 4096,
} as const;

const sha = z.string().regex(/^[0-9a-f]{40,64}$/);
const path = z
  .string()
  .min(1)
  .max(DEVICE_REVIEW_LIMITS.pathChars)
  .refine((p) => !p.includes('\0'));

/** the hidden refs a review writes (`refs/hive/runs|results|decisions/<id>[/<name>]`) */
export const DEVICE_REVIEW_REF_RE = /^refs\/hive\/(runs|results|decisions)\/[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)?$/;

/** A git operation of a result review, as the server asks for it (`cwd` = the repository on the device). */
export type DeviceReviewOp =
  | { op: 'snapshot' }
  | { op: 'commit'; tree: string; parent: string; message: string; ref: string }
  | { op: 'updateRef'; ref: string; sha: string }
  | { op: 'deleteRef'; ref: string }
  | { op: 'branch' }
  | { op: 'tree'; commit: string }
  | { op: 'hasCommit'; sha: string }
  | { op: 'files'; from: string; to: string }
  | { op: 'patches'; from: string; to: string; paths: { path: string; oldPath?: string }[] }
  | { op: 'commitToBranch'; tree: string; message: string }
  | { op: 'push'; branch: string }
  | { op: 'origin' };
export type DeviceReviewRequest = DeviceReviewOp & { cwd: string };

const fileChangeSchema = z.object({
  path,
  oldPath: path.nullable(),
  change: z.enum(['added', 'modified', 'deleted', 'renamed']),
  additions: z.number().int().nonnegative().max(1e9),
  deletions: z.number().int().nonnegative().max(1e9),
  binary: z.boolean(),
}) satisfies z.ZodType<ResultFileChange>;

/** what each operation answers (the device's `result`, checked before the server uses it) */
export const deviceReviewResultSchemas = {
  snapshot: z.object({ head: sha, tree: sha }),
  commit: z.object({ sha }),
  updateRef: z.object({}),
  deleteRef: z.object({}),
  branch: z.object({ branch: z.string().min(1).max(255).optional() }),
  tree: z.object({ tree: sha }),
  hasCommit: z.object({ exists: z.boolean() }),
  files: z.object({ files: z.array(fileChangeSchema).max(DEVICE_REVIEW_LIMITS.files) }),
  patches: z.object({
    patches: z
      .array(z.object({ path, patch: z.string().max(DEVICE_REVIEW_LIMITS.filePatchBytes).nullable() }))
      .max(DEVICE_REVIEW_LIMITS.files)
      .refine((list) => list.reduce((n, p) => n + (p.patch?.length ?? 0), 0) <= DEVICE_REVIEW_LIMITS.pageBytes, 'patch page too large'),
  }),
  commitToBranch: z.object({ sha, branch: z.string().min(1).max(255) }),
  push: z.object({}),
  origin: z.object({ url: z.string().max(2048).optional() }),
} as const satisfies Record<DeviceReviewOp['op'], z.ZodType>;
export type DeviceReviewResult<O extends DeviceReviewOp['op']> = z.infer<(typeof deviceReviewResultSchemas)[O]>;

/** `run.snapshot`: where a device run's result review starts (the commit `refs/hive/runs/<runId>` points to) */
export const runSnapshotSchema = z.object({
  t: z.literal('run.snapshot'),
  runId: z.string().uuid(),
  /** the repository on the device (absolute) */
  cwd: z
    .string()
    .min(1)
    .max(DEVICE_REVIEW_LIMITS.pathChars)
    .refine((p) => !p.includes('\0') && (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p)), 'absolute path'),
  commit: sha,
  head: sha,
  branch: z.string().min(1).max(255).nullable().optional(),
});
export type RunSnapshot = z.infer<typeof runSnapshotSchema>;

/**
 * The key a device worktree has on the server (`agent_runs.cwd`, `agent_result_reviews.workspace`):
 * `device:<deviceId>:<path on the device>`. A server path is absolute, so the two never mix.
 */
export function deviceWorkspace(deviceId: string, cwd: string): string {
  return `device:${deviceId}:${cwd}`;
}

export function parseDeviceWorkspace(workspace: string | null | undefined): { deviceId: string; cwd: string } | null {
  const m = workspace ? /^device:([0-9a-f-]{36}):(.+)$/i.exec(workspace) : null;
  return m ? { deviceId: m[1]!, cwd: m[2]! } : null;
}
