import type { AppContext, AppDeliveryProblem } from '@hive/plugin-sdk';
import { GitHubError, type GitHubClient } from './client.ts';
import { anyAnswer, pingHookSchema } from './schemas.ts';

type Kv = Pick<AppContext, 'kv'>;

export const PERMISSIONS = {
  checks: 'Checks: read / Actions: read',
  statuses: 'Commit statuses: read',
  contents: 'Contents: read',
  pulls: 'Pull requests: read',
} as const;
export type Permission = keyof typeof PERMISSIONS;

const PERMISSION_TRIGGERS: Record<Permission, string[]> = {
  checks: ['checks.finished'],
  statuses: ['checks.finished'],
  contents: ['checks.finished', 'merge_conflict.found'],
  pulls: ['checks.finished', 'merge_conflict.found'],
};

const WEBHOOK_TRIGGERS: Record<string, { name: string; triggers: string[]; onlySomeRepositories?: true }> = {
  check_suite: { name: 'Check suites', triggers: ['checks.finished'] },
  status: { name: 'Statuses', triggers: ['checks.finished'], onlySomeRepositories: true },
  pull_request_review: { name: 'Pull request reviews', triggers: ['review.submitted'] },
  pull_request_review_comment: { name: 'Pull request review comments', triggers: ['review_comment.created'] },
  push: { name: 'Pushes', triggers: ['merge_conflict.found'] },
};

const SUBSCRIBED_KEY = 'webhook:subscribed';
const receivedKey = (event: string) => `webhook:received:${event}`;
const deniedKey = (permission: Permission) => `permission:denied:${permission}`;

export class PermissionMissing extends Error {
  readonly permission: Permission;
  constructor(permission: Permission) {
    super(`The GitHub token has no permission ${PERMISSIONS[permission]}`);
    this.name = 'PermissionMissing';
    this.permission = permission;
  }
}

export function isDenied(err: unknown): boolean {
  return err instanceof GitHubError && err.status === 403 && /not accessible|permission|must have/i.test(err.message);
}

export async function withPermission<T>(ctx: Kv, permission: Permission, read: () => Promise<T>): Promise<T> {
  try {
    const value = await read();
    if (await ctx.kv.get(deniedKey(permission))) await ctx.kv.delete(deniedKey(permission));
    return value;
  } catch (err) {
    if (!isDenied(err)) throw err;
    await ctx.kv.set(deniedKey(permission), true);
    throw new PermissionMissing(permission);
  }
}

export async function noteWebhook(ctx: Kv, event: string | undefined, body: unknown): Promise<void> {
  if (event === 'ping') {
    const ping = pingHookSchema.safeParse(body);
    if (!ping.success) return;
    await ctx.kv.set(SUBSCRIBED_KEY, ping.data.hook.events.slice(0, 200));
    return;
  }
  if (!event || !Object.hasOwn(WEBHOOK_TRIGGERS, event)) return;
  if (!(await ctx.kv.get(receivedKey(event)))) await ctx.kv.set(receivedKey(event), true);
}

export async function deliveryProblems(ctx: Kv): Promise<AppDeliveryProblem[]> {
  const problems: AppDeliveryProblem[] = [];
  const subscribed = await ctx.kv.get(SUBSCRIBED_KEY);
  const known = Array.isArray(subscribed) ? subscribed : null;
  for (const [event, { name, triggers, onlySomeRepositories }] of Object.entries(WEBHOOK_TRIGGERS)) {
    if (known?.includes(event) || known?.includes('*') || (await ctx.kv.get(receivedKey(event)))) continue;
    if (onlySomeRepositories && !known) continue;
    problems.push({ kind: 'webhook_event', name, triggers, confirmed: known !== null && !onlySomeRepositories });
  }
  for (const [permission, triggers] of Object.entries(PERMISSION_TRIGGERS) as [Permission, string[]][]) {
    if (await ctx.kv.get(deniedKey(permission))) problems.push({ kind: 'permission', name: PERMISSIONS[permission], triggers, confirmed: true });
  }
  return problems;
}

export async function missingPermissions(gh: GitHubClient, repo: string): Promise<string[]> {
  const denied = async (path: string): Promise<boolean> => {
    try {
      await gh.get(path, anyAnswer, { per_page: 1 });
      return false;
    } catch (err) {
      return isDenied(err);
    }
  };
  const missing: string[] = [];
  if ((await denied(`/repos/${repo}/commits/HEAD/check-runs`)) && (await denied(`/repos/${repo}/actions/runs`))) missing.push(PERMISSIONS.checks);
  if (await denied(`/repos/${repo}/commits/HEAD/status`)) missing.push(PERMISSIONS.statuses);
  return missing;
}
