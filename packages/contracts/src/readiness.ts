import { z } from 'zod';

export const READINESS_CHECKS = ['instructions', 'commands', 'tests', 'lint', 'types', 'ci', 'branch_protection'] as const;
export type ReadinessCheck = (typeof READINESS_CHECKS)[number];
export const readinessCheckSchema = z.enum(READINESS_CHECKS);

export const READINESS_REASONS = {
  ok: ['found', 'built_in', 'worked', 'checks_seen', 'protected'],
  problem: ['not_found', 'empty_file', 'no_command', 'not_set', 'failed_setup', 'failed_start', 'failed_health', 'unprotected'],
  unknown: ['other_host', 'server_folder', 'github_off', 'github_no_access', 'no_branch', 'read_failed', 'incomplete', 'unknown_project', 'cannot_tell', 'not_used', 'not_on_github', 'ci_not_visible'],
} as const;
export type ReadinessState = keyof typeof READINESS_REASONS;
export type ReadinessReason<S extends ReadinessState = ReadinessState> = (typeof READINESS_REASONS)[S][number];

const EVIDENCE_CHARS = 200;
const detail = { check: readinessCheckSchema, evidence: z.string().max(EVIDENCE_CHARS).nullable(), at: z.string().nullable() };

export const readinessItemSchema = z.discriminatedUnion('state', [
  z.object({ ...detail, state: z.literal('ok'), reason: z.enum(READINESS_REASONS.ok) }),
  z.object({ ...detail, state: z.literal('problem'), reason: z.enum(READINESS_REASONS.problem) }),
  z.object({ ...detail, state: z.literal('unknown'), reason: z.enum(READINESS_REASONS.unknown) }),
]);
export type ReadinessItem = z.infer<typeof readinessItemSchema>;

export const readinessReportSchema = z.object({
  checkedAt: z.string(),
  checkedBy: z.object({ id: z.string(), name: z.string() }).nullable(),
  branch: z.string().nullable(),
  commit: z.string().nullable(),
  items: z.array(readinessItemSchema),
});
export type ReadinessReport = z.infer<typeof readinessReportSchema>;

export const repoReadinessSchema = z.object({
  repoId: z.string(),
  report: readinessReportSchema.nullable(),
  previous: readinessReportSchema.nullable(),
  openTasks: z.array(z.object({ check: readinessCheckSchema, taskId: z.string() })),
});
export type RepoReadiness = z.infer<typeof repoReadinessSchema>;

export const projectReadinessResponseSchema = z.object({ repos: z.array(repoReadinessSchema), canCheck: z.boolean() });
export type ProjectReadinessResponse = z.infer<typeof projectReadinessResponseSchema>;

export const repoReadinessResponseSchema = z.object({ readiness: repoReadinessSchema });
export type RepoReadinessResponse = z.infer<typeof repoReadinessResponseSchema>;

export const readinessTaskBodySchema = z.strictObject({ check: readinessCheckSchema });
export const readinessTaskResponseSchema = z.object({ taskId: z.string(), reused: z.boolean() });
export type ReadinessTaskResponse = z.infer<typeof readinessTaskResponseSchema>;

export interface ReadinessChange {
  check: ReadinessCheck;
  from: ReadinessState;
  to: ReadinessState;
}

export function readinessChanges(previous: Pick<ReadinessReport, 'items'>, current: Pick<ReadinessReport, 'items'>): ReadinessChange[] {
  const before = new Map(previous.items.map((i) => [i.check, i.state]));
  return current.items.flatMap(({ check, state }) => {
    const from = before.get(check);
    return from && from !== state ? [{ check, from, to: state }] : [];
  });
}

export function readinessEvidence(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, EVIDENCE_CHARS);
}
