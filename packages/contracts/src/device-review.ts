import { z } from 'zod';
import type { ResultFileChange } from './result-review.ts';

export const DEVICE_REVIEW_LIMITS = {
  files: 300,
  filePatchBytes: 256 * 1024,
  totalPatchBytes: 2 * 1024 * 1024,
  pageBytes: 640 * 1024,
  pathChars: 4096,
} as const;

const sha = z.string().regex(/^[0-9a-f]{40,64}$/);
const path = z
  .string()
  .min(1)
  .max(DEVICE_REVIEW_LIMITS.pathChars)
  .refine((p) => !p.includes('\0'));

export const DEVICE_REVIEW_REF_RE = /^refs\/hive\/(runs|results|decisions)\/[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)?$/;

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
  | { op: 'commitToBranch'; tree: string; message: string; parent?: string }
  | { op: 'push'; branch: string; sha: string; githubRepo: string }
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
  commitToBranch: z.object({ sha, branch: z.string().min(1).max(255), parent: sha.optional() }),
  push: z.object({}),
  origin: z.object({ url: z.string().max(2048).optional() }),
} as const satisfies Record<DeviceReviewOp['op'], z.ZodType>;
export type DeviceReviewResult<O extends DeviceReviewOp['op']> = z.infer<(typeof deviceReviewResultSchemas)[O]>;

export const runSnapshotSchema = z.object({
  t: z.literal('run.snapshot'),
  runId: z.string().uuid(),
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

export function deviceWorkspace(deviceId: string, cwd: string): string {
  return `device:${deviceId}:${cwd}`;
}

export function parseDeviceWorkspace(workspace: string | null | undefined): { deviceId: string; cwd: string } | null {
  const m = workspace ? /^device:([0-9a-f-]{36}):(.+)$/i.exec(workspace) : null;
  return m ? { deviceId: m[1]!, cwd: m[2]! } : null;
}
