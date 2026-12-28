import type { DeployCheckReason, DeployCheckSettings, DeployCheckState, DeployFigures, DeployWatchHours, Id, IsoDate, JsonObject, SentryDeploy } from '@hive/contracts';
import type { Queryable } from '../../../sdk.ts';
import { participantSql } from '../store.ts';
import { CLAIM_LEASE_MS } from './schedule.ts';

const ADOPT_BATCH = 50;

export interface CheckRow {
  id: Id;
  orgId: Id;
  projectId: Id;
  pullRequestId: Id;
  environment: string;
  watchHours: DeployWatchHours;
  mergedAt: IsoDate;
  mergeCommit: string | null;
  sentryProject: string | null;
  state: DeployCheckState;
  reason: DeployCheckReason | null;
  releaseVersion: string | null;
  releaseUrl: string | null;
  releaseCommits: number | null;
  deployedAt: IsoDate | null;
  figures: JsonObject | null;
  failures: number;
  handledAt: IsoDate | null;
  handledBy: Id | null;
  fixTaskId: Id | null;
  repo: string;
  number: number;
  url: string | null;
}

export interface SettingsRow {
  enabledAt: IsoDate | null;
  environment: string;
  watchHours: DeployWatchHours;
}

export async function settingsOf(db: Queryable, projectId: Id): Promise<SettingsRow | null> {
  const [row] = await db<SettingsRow[]>`SELECT enabled_at, environment, watch_hours FROM workflow_deploy_settings WHERE project_id = ${projectId}`;
  return row ?? null;
}

export async function saveSettings(db: Queryable, input: { orgId: Id; projectId: Id; userId: Id; settings: DeployCheckSettings }): Promise<void> {
  const { on, environment, hours } = input.settings;
  await db`
    INSERT INTO workflow_deploy_settings (project_id, org_id, enabled_at, environment, watch_hours, updated_by)
    VALUES (${input.projectId}, ${input.orgId}, ${on ? db`now()` : null}, ${environment}, ${hours}, ${input.userId})
    ON CONFLICT (project_id) DO UPDATE SET
      enabled_at = CASE WHEN ${on} THEN coalesce(workflow_deploy_settings.enabled_at, now()) END,
      environment = excluded.environment, watch_hours = excluded.watch_hours, updated_by = excluded.updated_by, updated_at = now()`;
}

export async function adoptMerged(db: Queryable): Promise<void> {
  await db`
    INSERT INTO workflow_deploy_checks (org_id, project_id, pull_request_id, environment, watch_hours, merged_at, merge_commit)
    SELECT p.org_id, s.project_id, p.id, s.environment, s.watch_hours, p.ended_at,
           (SELECT m.merge_commit FROM workflow_merges m WHERE m.pull_request_id = p.id AND m.state = 'merged')
    FROM workflow_pull_requests p
    CROSS JOIN LATERAL (
      SELECT ds.* FROM workflow_pull_request_runs l
      JOIN workflow_runs r ON r.id = l.run_id AND l.link <> 'trigger'
      JOIN workflow_deploy_settings ds ON ds.project_id = r.project_id AND ds.org_id = p.org_id
      WHERE l.pull_request_id = p.id AND ds.enabled_at <= p.ended_at
      ORDER BY r.started_at DESC LIMIT 1) s
    WHERE p.state = 'merged' AND NOT EXISTS (SELECT 1 FROM workflow_deploy_checks c WHERE c.pull_request_id = p.id)
    ORDER BY p.ended_at LIMIT ${ADOPT_BATCH}
    ON CONFLICT DO NOTHING`;
}

const checkColumns = (db: Queryable) => db`
  c.id, c.org_id, c.project_id, c.pull_request_id, c.environment, c.watch_hours, c.merged_at, c.merge_commit, c.sentry_project, c.state, c.reason,
  c.release_version, c.release_url, c.release_commits, c.deployed_at, c.figures, c.failures, c.handled_at, c.handled_by, c.fix_task_id, p.repo, p.number, p.url`;

export async function claimDue(db: Queryable): Promise<CheckRow | null> {
  const [row] = await db<CheckRow[]>`
    UPDATE workflow_deploy_checks c SET next_check_at = now() + ${CLAIM_LEASE_MS} * interval '1 millisecond'
    FROM workflow_pull_requests p
    WHERE p.id = c.pull_request_id AND c.id IN (
      SELECT id FROM workflow_deploy_checks WHERE next_check_at <= now() ORDER BY next_check_at LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING ${checkColumns(db)}`;
  return row ?? null;
}

export async function saveSource(db: Queryable, id: Id, source: { sentryProject: string; mergeCommit: string }): Promise<void> {
  await db`UPDATE workflow_deploy_checks SET sentry_project = ${source.sentryProject}, merge_commit = ${source.mergeCommit} WHERE id = ${id}`;
}

export async function startWatching(db: Queryable, id: Id, deploy: SentryDeploy): Promise<void> {
  await db`
    UPDATE workflow_deploy_checks SET state = 'watching', release_version = ${deploy.version}, release_url = ${deploy.url}, release_commits = ${deploy.commits},
      deployed_at = ${deploy.deployedAt}, next_check_at = now(), failures = 0
    WHERE id = ${id} AND state = 'waiting'`;
}

export async function checkAgain(db: Queryable, id: Id, next: { at: IsoDate; failures: number; figures?: DeployFigures }): Promise<void> {
  await db`
    UPDATE workflow_deploy_checks SET next_check_at = ${next.at}, failures = ${next.failures}
      ${next.figures ? db`, figures = ${db.json({ ...next.figures })}` : db``}
    WHERE id = ${id} AND next_check_at IS NOT NULL`;
}

export async function postponeOrg(db: Queryable, orgId: Id, until: IsoDate): Promise<void> {
  await db`UPDATE workflow_deploy_checks SET next_check_at = ${until} WHERE org_id = ${orgId} AND next_check_at < ${until}`;
}

export async function finish(db: Queryable, id: Id, end: { state: DeployCheckState; reason: DeployCheckReason | null; figures?: DeployFigures }): Promise<boolean> {
  const rows = await db`
    UPDATE workflow_deploy_checks SET state = ${end.state}, reason = ${end.reason}, finished_at = now(), next_check_at = NULL
      ${end.figures ? db`, figures = ${db.json({ ...end.figures })}` : db``}
    WHERE id = ${id} AND next_check_at IS NOT NULL RETURNING id`;
  return rows.length > 0;
}

export interface MergedPullRequest {
  runId: Id;
  pullRequestId: Id;
  repo: string;
  number: number;
  url: string | null;
}

export async function mergedPullRequestsOf(db: Queryable, runIds: Id[]): Promise<MergedPullRequest[]> {
  if (!runIds.length) return [];
  return db<MergedPullRequest[]>`
    SELECT DISTINCT ON (p.ended_at, p.id) l.run_id, p.id AS pull_request_id, p.repo, p.number, p.url
    FROM workflow_pull_requests p JOIN workflow_pull_request_runs l ON l.pull_request_id = p.id AND l.link <> 'trigger'
    WHERE l.run_id = ANY(${runIds}::uuid[]) AND p.state = 'merged'
    ORDER BY p.ended_at DESC, p.id, l.run_id LIMIT 5`;
}

export async function checksOf(db: Queryable, pullRequestIds: Id[]): Promise<CheckRow[]> {
  return db<CheckRow[]>`
    SELECT ${checkColumns(db)} FROM workflow_deploy_checks c JOIN workflow_pull_requests p ON p.id = c.pull_request_id
    WHERE c.pull_request_id = ANY(${pullRequestIds}::uuid[])`;
}

export async function readableCheck(db: Queryable, input: { id: Id; orgId: Id; userId: Id }): Promise<(CheckRow & { runId: Id }) | null> {
  const [row] = await db<(CheckRow & { runId: Id })[]>`
    SELECT ${checkColumns(db)}, r.id AS run_id
    FROM workflow_deploy_checks c JOIN workflow_pull_requests p ON p.id = c.pull_request_id
    JOIN workflow_pull_request_runs l ON l.pull_request_id = p.id AND l.link <> 'trigger'
    JOIN workflow_runs r ON r.id = l.run_id
    WHERE c.id = ${input.id} AND c.org_id = ${input.orgId} AND ${participantSql(db, input.userId)}
    ORDER BY r.started_at DESC LIMIT 1`;
  return row ?? null;
}

export async function handleRegression(db: Queryable, check: Pick<CheckRow, 'id' | 'projectId' | 'releaseVersion' | 'environment'>, input: { userId: Id; taskId: Id | null }): Promise<Id[]> {
  const sameRelease = db`(c.id = ${check.id} OR (${input.taskId !== null} AND c.project_id = ${check.projectId} AND c.release_version = ${check.releaseVersion} AND c.environment = ${check.environment}))`;
  const rows = await db<{ id: Id }[]>`
    UPDATE workflow_deploy_checks c SET handled_at = now(), handled_by = ${input.userId}, fix_task_id = ${input.taskId}
    WHERE ${sameRelease} AND c.state = 'regression' AND c.handled_at IS NULL RETURNING c.id`;
  return rows.map((r) => r.id);
}

export interface OpenRegression {
  id: Id;
  runId: Id;
  projectId: Id;
  repo: string;
  number: number;
  reason: DeployCheckReason;
  figures: JsonObject;
  finishedAt: IsoDate;
  workflowName: string;
}

const memberOf = (db: Queryable, userId: ReturnType<typeof personOf>) => db`EXISTS (SELECT 1 FROM org_members om WHERE om.org_id = c.org_id AND om.user_id = ${userId})`;
const personOf = (db: Queryable) => db`coalesce(r.acting_user_id, CASE WHEN r.started_by_kind = 'user' THEN r.started_by_id END)`;

export async function openRegressionsFor(db: Queryable, q: { orgId: Id; userId: Id; admin: boolean; projectId: Id | null }): Promise<OpenRegression[]> {
  return db<OpenRegression[]>`
    SELECT c.id, c.project_id, p.repo, p.number, c.reason, c.figures, c.finished_at, who.run_id, who.workflow_name
    FROM workflow_deploy_checks c JOIN workflow_pull_requests p ON p.id = c.pull_request_id
    CROSS JOIN LATERAL (
      SELECT * FROM (
        SELECT 1 AS turn, m.requested_by AS user_id, m.run_id, r.started_at, w.name AS workflow_name
        FROM workflow_merges m JOIN workflow_runs r ON r.id = m.run_id JOIN workflows w ON w.id = r.workflow_id
        WHERE m.pull_request_id = p.id AND m.state = 'merged' AND ${memberOf(db, db`m.requested_by`)}
        UNION ALL
        SELECT 2, ${personOf(db)}, r.id, r.started_at, w.name
        FROM workflow_pull_request_runs l JOIN workflow_runs r ON r.id = l.run_id JOIN workflows w ON w.id = r.workflow_id
        WHERE l.pull_request_id = p.id AND l.link <> 'trigger' AND ${memberOf(db, personOf(db))}
        UNION ALL
        SELECT 3, ${q.userId}::uuid, r.id, r.started_at, w.name
        FROM workflow_pull_request_runs l JOIN workflow_runs r ON r.id = l.run_id JOIN workflows w ON w.id = r.workflow_id
        WHERE l.pull_request_id = p.id AND l.link <> 'trigger' AND ${q.admin}::boolean AND ${participantSql(db, q.userId)}
      ) people ORDER BY turn, started_at DESC LIMIT 1) who
    WHERE c.org_id = ${q.orgId} AND c.state = 'regression' AND c.handled_at IS NULL AND who.user_id = ${q.userId}
      ${q.projectId ? db`AND c.project_id = ${q.projectId}` : db``}
    ORDER BY c.finished_at DESC LIMIT 30`;
}
