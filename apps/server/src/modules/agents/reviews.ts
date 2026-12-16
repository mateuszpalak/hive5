import { randomUUID } from 'node:crypto';
import {
  canMergeResult,
  commentLocation,
  diffCommentsMessage,
  type DiffComment,
  type AgentRunContext,
  type Id,
  type IsoDate,
  type LongFlowRequest,
  type ResultDiff,
  type ResultFileChange,
  type ResultMerge,
  type ResultPerson,
  type ResultReview,
  type ResultReviewStatus,
  type ResultVersionReviewer,
  type ResultVersionStatus,
  type RunSnapshot,
  deviceWorkspace,
  parseDeviceWorkspace,
} from '@hive/contracts';
import type { Localizable, ModuleContext, Queryable } from '../../sdk.ts';
import { conflict, createKeyedLock, forbidden, HttpError, notFound, sm } from '../../sdk.ts';
import { createRunAccess, runParticipants } from './access.ts';
import * as repo from './repo.ts';
import { ReviewGit, ReviewGitError, resultRef, reviewGitFor } from './review-git.ts';
import { pushAccepted, type PushOutcome } from './review-push.ts';
import type { AgentRunDetails } from './types.ts';
import type { WorkspaceInfo } from './workspace.ts';

export interface ReviseRequest {
  agentId: Id;
  actingUserId: Id;
  prompt: string;
  context: AgentRunContext;
  idempotencyKey: string;
  longFlow?: LongFlowRequest;
  waitForMe?: boolean;
}

export interface ReviewActor {
  id: Id;
  name: string;
  client: 'web' | 'desktop' | 'mobile' | 'api';
}

export interface RunReviewContext {
  reviewId: Id;
  version: number;
  feedback: string;
}

interface ReviewRow {
  id: Id;
  orgId: Id;
  agentId: Id;
  agentName: string;
  taskId: Id | null;
  projectId: Id | null;
  workspace: string;
  branch: string | null;
  baseSha: string;
  status: ResultReviewStatus;
  acceptedVersion: number | null;
  acceptedBy: Id | null;
  acceptedAt: IsoDate | null;
  revisionRunId: Id | null;
  mergedAt: IsoDate | null;
  mergedBy: Id | null;
  mergeSha: string | null;
  mergeBranch: string | null;
  mergePushed: boolean;
  mergeUrl: string | null;
  mergeError: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

interface VersionRow {
  id: Id;
  reviewId: Id;
  version: number;
  runId: Id;
  commitSha: string;
  treeSha: string;
  files: ResultFileChange[];
  additions: number;
  deletions: number;
  feedback: string | null;
  feedbackBy: Id | null;
  status: ResultVersionStatus;
  decidedBy: Id | null;
  decidedAt: IsoDate | null;
  createdAt: IsoDate;
}

const REVIEW_COLS = `r.id, r.org_id, r.agent_id, a.name AS agent_name, r.task_id, r.project_id, r.workspace, r.branch, r.base_sha,
  CASE WHEN r.status = 'merging' THEN 'accepted' ELSE r.status END AS status, r.accepted_version,
  r.accepted_by, r.accepted_at, r.revision_run_id, r.merged_at, r.merged_by, r.merge_sha, r.merge_branch, r.merge_pushed, r.merge_url, r.merge_error, r.created_at, r.updated_at`;
const VERSION_COLS = `id, review_id, version, run_id, commit_sha, tree_sha, files, additions, deletions, feedback, feedback_by, status, decided_by, decided_at, created_at`;
const ACTIVE_RUN_STATUSES = ['queued', 'running', 'blocked', 'waiting_for_runner'] as const;

export function reviewContextOf(context: AgentRunContext | null | undefined): RunReviewContext | null {
  const value: unknown = context?.['review'];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { reviewId, version, feedback } = value as Record<string, unknown>;
  if (typeof reviewId !== 'string' || typeof version !== 'number' || typeof feedback !== 'string') return null;
  return { reviewId, version, feedback };
}

export type PromptComment = Pick<DiffComment, 'path' | 'side' | 'start' | 'end' | 'quote' | 'body' | 'version' | 'outdated'>;

export function revisionPrompt(input: { version: number; feedback: string; by: string; comments?: readonly PromptComment[] }): string {
  return [
    `A revision of version v${input.version} of your result (review of the changes in the repository) from: ${input.by}.`,
    '',
    diffCommentsMessage(input.feedback, input.comments ?? []),
    '',
    'Make the fixes in the same working directory.',
  ].join('\n');
}

export function feedbackSummary(feedback: string, comments: readonly Pick<DiffComment, 'path' | 'start' | 'end'>[]): string {
  const where = comments.length ? `Line comments: ${comments.map(commentLocation).join(', ')}` : '';
  return [feedback.trim(), where].filter(Boolean).join('\n\n');
}

export { pullRequestUrl } from './review-push.ts';

const refuse = (message: Localizable): never => {
  throw conflict(message);
};

export class ResultReviews {
  readonly #ctx: ModuleContext;
  readonly #git: ReviewGit;
  readonly #access: ReturnType<typeof createRunAccess>;
  readonly #locks = createKeyedLock();
  readonly #startRun: (request: ReviseRequest) => Promise<{ runId: Id }>;

  constructor(ctx: ModuleContext, opts: { startRun: (request: ReviseRequest) => Promise<{ runId: Id }>; git?: ReviewGit }) {
    this.#ctx = ctx;
    this.#startRun = opts.startRun;
    this.#git = opts.git ?? reviewGitFor(ctx);
    this.#access = createRunAccess(ctx);
    ctx.onReady(() => this.#recoverInterruptedMerges().catch((err: unknown) => ctx.log.warn({ err }, 'result review: recovering interrupted merges failed')));
  }

  async beginRun(runId: Id, workspace: WorkspaceInfo): Promise<void> {
    if (workspace.startCommit) await this.#recordWorkspaceStart(runId, workspace.cwd, workspace.branch, workspace.startCommit);
    if (workspace.kind !== 'worktree' || !this.#git.isRepository(workspace.cwd)) return;
    const [run] = await this.#ctx.db<{ startCommit: string | null }[]>`SELECT start_commit FROM agent_runs WHERE id = ${runId}`;
    if (run?.startCommit) return;
    try {
      const snap = await this.#git.snapshot(workspace.cwd);
      const sha = await this.#git.commit(workspace.cwd, { tree: snap.tree, parent: snap.head, message: 'Hive5: state before the agent turn', ref: `refs/hive/runs/${runId}` });
      await this.#ctx.db`UPDATE agent_runs SET start_commit = ${sha} WHERE id = ${runId}`;
    } catch (err) {
      this.#ctx.log.warn({ err, runId }, 'result review: snapshot before the turn failed');
    }
  }

  async #recordWorkspaceStart(runId: Id, cwd: string, branch: string | null, startCommit: string): Promise<void> {
    await this.#ctx.db`
      INSERT INTO agent_workspace_starts (workspace, org_id, branch, start_commit)
      SELECT ${cwd}, org_id, ${branch}, ${startCommit} FROM agent_runs WHERE id = ${runId}
      ON CONFLICT (workspace) DO UPDATE SET org_id = EXCLUDED.org_id, branch = EXCLUDED.branch, start_commit = EXCLUDED.start_commit, created_at = now()`;
  }

  async beginDeviceRun(runId: Id, snapshot: Omit<RunSnapshot, 't' | 'runId'>): Promise<void> {
    const [run] = await this.#ctx.db<{ runner: string; startCommit: string | null }[]>`SELECT runner, start_commit FROM agent_runs WHERE id = ${runId}`;
    if (!run?.runner.startsWith('device:') || run.startCommit) return;
    const workspace = deviceWorkspace(run.runner.slice('device:'.length), snapshot.cwd);
    await this.#ctx.db`UPDATE agent_runs SET cwd = ${workspace}, branch = ${snapshot.branch ?? null}, start_commit = ${snapshot.commit} WHERE id = ${runId} AND start_commit IS NULL`;
  }

  async completeRun(runId: Id): Promise<void> {
    const [row] = await this.#ctx.db<{ startCommit: string | null; cwd: string | null }[]>`SELECT start_commit, cwd FROM agent_runs WHERE id = ${runId}`;
    const startCommit = row?.startCommit ?? null;
    const cwd = row?.cwd ?? null;
    if (startCommit && cwd) {
      try {
        await this.#locks.run(cwd, () => this.#record(runId, cwd, startCommit));
      } catch (err) {
        this.#ctx.log.warn({ err, runId }, 'result review: recording the version failed');
      } finally {
        await this.#ctx.db`UPDATE agent_runs SET start_commit = NULL WHERE id = ${runId}`.catch(() => {});
        if (this.#git.isRepository(cwd)) await this.#git.deleteRef(cwd, `refs/hive/runs/${runId}`).catch(() => {});
      }
    }
    const released = await this.#ctx.db<{ id: Id }[]>`
      UPDATE agent_result_reviews SET status = 'pending', revision_run_id = NULL, updated_at = now()
      WHERE revision_run_id = ${runId} AND status = 'revising' RETURNING id`;
    for (const r of released) await this.#emit(r.id);
  }

  async #record(runId: Id, cwd: string, startCommit: string): Promise<void> {
    const { db } = this.#ctx;
    const run = await repo.getRun(db, runId);
    if (!run) return;
    const end = await this.#git.snapshot(cwd);
    const open = await this.#openReview(db, run.orgId, cwd);
    const startTree = await this.#git.treeOf(cwd, startCommit);
    const latest = open ? await this.#latestVersion(db, open.id) : null;
    if (end.tree === startTree || (latest && latest.treeSha === end.tree)) return;
    const review = open ?? (await this.#createReview(run, cwd, startCommit));
    const version = (latest?.version ?? 0) + 1;
    const commitSha = await this.#git.commit(cwd, { tree: end.tree, parent: end.head, message: `Hive5: agent result v${version}`, ref: resultRef(review.id, `v${version}`) });
    const files = await this.#git.files(cwd, review.baseSha, commitSha);
    const additions = files.reduce((n, f) => n + f.additions, 0);
    const deletions = files.reduce((n, f) => n + f.deletions, 0);
    const answered = reviewContextOf(run.context);
    const feedback = answered && answered.reviewId === review.id ? answered.feedback : null;
    await db.begin(async (tx) => {
      await tx`UPDATE agent_result_versions SET status = 'superseded' WHERE review_id = ${review.id} AND status <> 'superseded'`;
      await tx`
        INSERT INTO agent_result_versions (review_id, org_id, version, run_id, commit_sha, tree_sha, files, additions, deletions, feedback, feedback_by)
        VALUES (${review.id}, ${run.orgId}, ${version}, ${runId}, ${commitSha}, ${end.tree}, ${tx.json(files as never)}, ${additions}, ${deletions}, ${feedback}, ${feedback ? run.actingUserId : null})`;
      await tx`
        UPDATE agent_result_reviews SET accepted_version = NULL, accepted_by = NULL, accepted_at = NULL,
          status = CASE WHEN revision_run_id IS NOT NULL AND revision_run_id <> ${runId} THEN 'revising' ELSE 'pending' END,
          revision_run_id = CASE WHEN revision_run_id = ${runId} THEN NULL ELSE revision_run_id END, updated_at = now()
        WHERE id = ${review.id}`;
    });
    await this.#emit(review.id);
  }

  async #createReview(run: AgentRunDetails, cwd: string, startCommit: string): Promise<ReviewRow> {
    const { db } = this.#ctx;
    const branch = await this.#git.branchOf(cwd);
    const projectId = typeof run.context.projectId === 'string' ? run.context.projectId : null;
    const taskId = typeof run.context.taskId === 'string' ? run.context.taskId : null;
    const [created] = await db<{ id: Id }[]>`
      INSERT INTO agent_result_reviews (org_id, agent_id, task_id, project_id, workspace, branch, base_sha)
      VALUES (${run.orgId}, ${run.agentId}, ${taskId}, ${projectId}, ${cwd}, ${branch}, ${startCommit})
      RETURNING id`;
    await this.#git.updateRef(cwd, resultRef(created!.id, 'base'), startCommit);
    return (await this.#reviewRow(db, created!.id))!;
  }

  async revisionFailed(reviewId: Id, runId: Id | null): Promise<void> {
    await this.#ctx.db`
      UPDATE agent_result_reviews SET status = 'pending', revision_run_id = NULL, updated_at = now()
      WHERE id = ${reviewId} AND status = 'revising' AND (revision_run_id IS NULL OR revision_run_id = ${runId})`;
    await this.#emit(reviewId);
  }

  async #openReview(db: Queryable, orgId: Id, cwd: string): Promise<ReviewRow | null> {
    const [row] = await db<ReviewRow[]>`
      SELECT ${db.unsafe(REVIEW_COLS)} FROM agent_result_reviews r JOIN agents a ON a.id = r.agent_id
      WHERE r.org_id = ${orgId} AND r.workspace = ${cwd} AND r.status <> 'merged'`;
    return row ?? null;
  }

  async #reviewRow(db: Queryable, id: Id): Promise<ReviewRow | null> {
    const [row] = await db<ReviewRow[]>`SELECT ${db.unsafe(REVIEW_COLS)} FROM agent_result_reviews r JOIN agents a ON a.id = r.agent_id WHERE r.id = ${id}`;
    return row ?? null;
  }

  async #versions(db: Queryable, reviewId: Id): Promise<VersionRow[]> {
    return db<VersionRow[]>`SELECT ${db.unsafe(VERSION_COLS)} FROM agent_result_versions WHERE review_id = ${reviewId} ORDER BY version`;
  }

  async #latestVersion(db: Queryable, reviewId: Id): Promise<VersionRow | null> {
    const [row] = await db<VersionRow[]>`SELECT ${db.unsafe(VERSION_COLS)} FROM agent_result_versions WHERE review_id = ${reviewId} ORDER BY version DESC LIMIT 1`;
    return row ?? null;
  }

  async #runsOf(reviewId: Id): Promise<AgentRunDetails[]> {
    const rows = await this.#ctx.db<{ runId: Id }[]>`
      SELECT run_id FROM agent_result_versions WHERE review_id = ${reviewId}
      UNION SELECT revision_run_id FROM agent_result_reviews WHERE id = ${reviewId} AND revision_run_id IS NOT NULL`;
    return repo.getRuns(
      this.#ctx.db,
      rows.map((r) => r.runId),
    );
  }

  async #readable(reviewId: Id, viewerId: Id, orgId?: Id): Promise<{ row: ReviewRow; versions: VersionRow[]; runs: AgentRunDetails[] } | null> {
    const row = await this.#reviewRow(this.#ctx.db, reviewId);
    if (!row || (orgId && row.orgId !== orgId)) return null;
    const runs = await this.#runsOf(reviewId);
    const role = await this.#ctx.auth.getOrgRole(viewerId, row.orgId);
    const allowed = await this.#access.filter(viewerId, runs, role);
    if (!runs.length || allowed.length !== runs.length) return null;
    return { row, versions: await this.#versions(this.#ctx.db, reviewId), runs };
  }

  async access(
    reviewId: Id,
    viewerId: Id,
    orgId: Id,
  ): Promise<{ workspace: string; baseSha: string; status: ResultReviewStatus; versions: { version: number; commitSha: string; runId: Id }[] } | null> {
    const found = await this.#readable(reviewId, viewerId, orgId);
    if (!found) return null;
    return {
      workspace: found.row.workspace,
      baseSha: found.row.baseSha,
      status: found.row.status,
      versions: found.versions.map((v) => ({ version: v.version, commitSha: v.commitSha, runId: v.runId })),
    };
  }

  async openFor(orgId: Id, cwd: string): Promise<{ id: Id; baseSha: string; latestVersion: number | null } | null> {
    const row = await this.#openReview(this.#ctx.db, orgId, cwd);
    if (!row) return null;
    const latest = await this.#latestVersion(this.#ctx.db, row.id);
    return { id: row.id, baseSha: row.baseSha, latestVersion: latest?.version ?? null };
  }

  async get(reviewId: Id, viewer: ReviewActor, orgId?: Id): Promise<ResultReview | null> {
    const found = await this.#readable(reviewId, viewer.id, orgId);
    if (!found) return null;
    const reviewers = await this.#reviewerRuns(found.row, found.versions, viewer.id);
    return this.#toWire(found.row, found.versions, viewer, found.runs, reviewers);
  }

  async #reviewerRuns(row: ReviewRow, versions: VersionRow[], viewerId: Id): Promise<Map<number, ResultVersionReviewer[]>> {
    const out = new Map<number, ResultVersionReviewer[]>();
    const first = versions[0];
    if (!row.taskId || !first) return out;
    const ids = await this.#ctx.db<{ id: Id }[]>`
      SELECT id FROM agent_runs
      WHERE context ? 'reviewer' AND context ->> 'taskId' = ${row.taskId} AND org_id = ${row.orgId} AND started_at >= ${first.createdAt}
      ORDER BY started_at LIMIT 50`;
    if (!ids.length) return out;
    const runs = await repo.getRuns(
      this.#ctx.db,
      ids.map((r) => r.id),
    );
    const role = await this.#ctx.auth.getOrgRole(viewerId, row.orgId);
    const readable = await this.#access.filter(viewerId, runs, role);
    for (const run of readable.sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
      const version = versions.findLast((v) => new Date(v.createdAt).getTime() <= new Date(run.startedAt).getTime());
      if (!version) continue;
      const workflowRunId = typeof run.context.workflowRunId === 'string' ? run.context.workflowRunId : null;
      out.set(version.version, [...(out.get(version.version) ?? []), { runId: run.id, provider: run.provider, model: run.model, workflowRunId, status: run.status }]);
    }
    return out;
  }

  async forRun(runId: Id, viewer: ReviewActor): Promise<ResultReview | null> {
    const [row] = await this.#ctx.db<{ reviewId: Id }[]>`
      SELECT review_id FROM agent_result_versions WHERE run_id = ${runId}
      UNION ALL SELECT id FROM agent_result_reviews WHERE revision_run_id = ${runId}
      LIMIT 1`;
    return row ? this.get(row.reviewId, viewer) : null;
  }

  async forRuns(runIds: Id[], viewer: ReviewActor, orgId: Id): Promise<{ runs: { runId: Id; reviewId: Id }[]; reviews: ResultReview[] }> {
    if (!runIds.length) return { runs: [], reviews: [] };
    const rows = await this.#ctx.db<{ runId: Id; reviewId: Id }[]>`
      SELECT v.run_id, v.review_id FROM agent_result_versions v WHERE v.run_id = ANY(${runIds}::uuid[]) AND v.org_id = ${orgId}
      UNION SELECT r.revision_run_id, r.id FROM agent_result_reviews r WHERE r.revision_run_id = ANY(${runIds}::uuid[]) AND r.org_id = ${orgId}`;
    const reviews = (await Promise.all([...new Set(rows.map((r) => r.reviewId))].map((id) => this.get(id, viewer, orgId)))).filter((r): r is ResultReview => r !== null);
    const visible = new Set(reviews.map((r) => r.id));
    return { runs: rows.filter((r) => visible.has(r.reviewId)), reviews };
  }

  async #toWire(row: ReviewRow, versions: VersionRow[], viewer: ReviewActor, runs: AgentRunDetails[] = [], reviewers = new Map<number, ResultVersionReviewer[]>()): Promise<ResultReview> {
    const runById = new Map(runs.map((r) => [r.id, r]));
    const ids = [row.acceptedBy, row.mergedBy, ...versions.flatMap((v) => [v.decidedBy, v.feedbackBy])].filter((id): id is Id => Boolean(id));
    const names = await repo.userNames(this.#ctx.db, ids);
    const person = (id: Id | null): ResultPerson | null => (id ? { id, name: names.get(id) ?? null } : null);
    const merge: ResultMerge | null =
      row.mergedAt && row.mergeSha && row.mergedBy
        ? {
            at: row.mergedAt,
            by: person(row.mergedBy)!,
            commitSha: row.mergeSha,
            branch: row.mergeBranch ?? row.branch ?? '',
            pushed: row.mergePushed,
            pullRequestUrl: row.mergeUrl,
            pushError: row.mergeError,
          }
        : null;
    return {
      id: row.id,
      orgId: row.orgId,
      agentId: row.agentId,
      agentName: row.agentName,
      taskId: row.taskId,
      projectId: row.projectId,
      branch: row.branch,
      baseSha: row.baseSha,
      status: row.status,
      latestVersion: versions.at(-1)?.version ?? 0,
      acceptedVersion: row.acceptedVersion,
      acceptedBy: person(row.acceptedBy),
      acceptedAt: row.acceptedAt,
      revisionRunId: row.revisionRunId,
      merge,
      versions: versions.map((v) => ({
        id: v.id,
        version: v.version,
        runId: v.runId,
        commitSha: v.commitSha,
        feedback: v.feedback,
        feedbackBy: person(v.feedbackBy),
        files: v.files,
        additions: v.additions,
        deletions: v.deletions,
        status: v.status,
        decidedBy: person(v.decidedBy),
        decidedAt: v.decidedAt,
        createdAt: v.createdAt,
        author: runById.has(v.runId) ? { provider: runById.get(v.runId)!.provider, model: runById.get(v.runId)!.model } : null,
        reviewers: reviewers.get(v.version) ?? [],
      })),
      canDecide: viewer.client !== 'api' && row.status !== 'merged',
      canAccept: viewer.client !== 'api' && row.status !== 'merged' && isReviewStarter(runs, viewer.id),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async diff(reviewId: Id, viewer: ReviewActor, orgId: Id, query: { version: number; against?: number | undefined }): Promise<ResultDiff> {
    const found = await this.#readable(reviewId, viewer.id, orgId);
    if (!found) throw notFound(sm('resultReviewNotFound'));
    const to = found.versions.find((v) => v.version === query.version);
    const from = query.against === undefined ? null : found.versions.find((v) => v.version === query.against);
    if (!to || from === undefined) throw notFound(sm('noSuchVersion'));
    if (!this.#git.isRepository(found.row.workspace)) throw new HttpError(410, 'gone', sm('workingDirectoryGoneNoDiff'));
    try {
      const result = await this.#git.diff(found.row.workspace, from ? from.commitSha : found.row.baseSha, to.commitSha);
      return { reviewId, from: from ? from.version : null, to: to.version, ...result };
    } catch (err) {
      throw reviewGitHttpError(err);
    }
  }

  #assertHuman(actor: ReviewActor): void {
    if (actor.client === 'api') throw forbidden(sm('versionAcceptedApprovedPersonHive5App'));
  }

  async #decidable(reviewId: Id, actor: ReviewActor, orgId: Id, version: number): Promise<{ row: ReviewRow; latest: VersionRow; runs: AgentRunDetails[] }> {
    this.#assertHuman(actor);
    const found = await this.#readable(reviewId, actor.id, orgId);
    if (!found) throw notFound(sm('resultReviewNotFound'));
    const latest = found.versions.at(-1);
    if (!latest) throw notFound(sm('reviewNoVersionYet'));
    if (version !== latest.version) refuse(sm('reviewVersionOutdated', { version, latest: latest.version }));
    if (found.row.status === 'merged') refuse(sm('versionAlreadyOnBranch'));
    return { row: found.row, latest, runs: found.runs };
  }

  async #acceptable(reviewId: Id, actor: ReviewActor, orgId: Id, version: number): Promise<{ row: ReviewRow; latest: VersionRow }> {
    const found = await this.#decidable(reviewId, actor, orgId, version);
    if (!isReviewStarter(found.runs, actor.id)) throw forbidden(sm('resultAcceptStarterOnly'));
    return found;
  }

  async accept(reviewId: Id, actor: ReviewActor, orgId: Id, version: number): Promise<ResultReview> {
    const { row, latest } = await this.#acceptable(reviewId, actor, orgId, version);
    if (row.status === 'revising') refuse(sm('agentRevisingWait'));
    if (row.status === 'accepted') refuse(sm('versionAlreadyAccepted', { version }));
    const { db } = this.#ctx;
    const updated = await db.begin(async (tx) => {
      const [r] = await tx<{ id: Id }[]>`
        UPDATE agent_result_reviews SET status = 'accepted', accepted_version = ${version}, accepted_by = ${actor.id}, accepted_at = now(), updated_at = now()
        WHERE id = ${reviewId} AND status = 'pending'
          AND (SELECT max(version) FROM agent_result_versions WHERE review_id = ${reviewId}) = ${version}
        RETURNING id`;
      if (!r) return false;
      await tx`UPDATE agent_result_versions SET status = 'accepted', decided_by = ${actor.id}, decided_at = now() WHERE id = ${latest.id}`;
      return true;
    });
    if (!updated) refuse(sm('reviewChangedRefresh'));
    await this.#ctx.audit({ orgId, actor: { kind: 'user', id: actor.id }, action: 'agent.result.accepted', target: reviewId, data: { version, runId: latest.runId } });
    await this.#emit(reviewId);
    return (await this.get(reviewId, actor, orgId))!;
  }

  async revise(
    reviewId: Id,
    actor: ReviewActor,
    orgId: Id,
    input: { version: number; feedback: string; requestId?: string | undefined; comments?: readonly PromptComment[]; longFlow?: LongFlowRequest },
  ): Promise<{ review: ResultReview; runId: Id }> {
    const comments = input.comments ?? [];
    if (!input.feedback.trim() && !comments.length) throw new HttpError(400, 'validation_failed', sm('writeWhatAgentShouldFix'));
    const feedback = feedbackSummary(input.feedback, comments);
    const { row, latest, runs } = await this.#decidable(reviewId, actor, orgId, input.version);
    if (row.status === 'revising') refuse(sm('agentAlreadyRevising'));
    const source = runs.find((r) => r.id === latest.runId);
    if (!source) throw notFound(sm('runVersionNotFound'));
    const claimed = await this.#ctx.db.begin(async (tx) => {
      const [r] = await tx<{ id: Id }[]>`
        UPDATE agent_result_reviews SET status = 'revising', revision_run_id = NULL, accepted_version = NULL, accepted_by = NULL, accepted_at = NULL, updated_at = now()
        WHERE id = ${reviewId} AND status IN ('pending', 'accepted')
          AND (SELECT max(version) FROM agent_result_versions WHERE review_id = ${reviewId}) = ${input.version}
        RETURNING id`;
      if (r) await tx`UPDATE agent_result_versions SET status = 'pending', decided_by = NULL, decided_at = NULL WHERE id = ${latest.id} AND status = 'accepted'`;
      return Boolean(r);
    });
    if (!claimed) refuse(sm('reviewChangedRefresh'));
    let runId: Id;
    try {
      ({ runId } = await this.#startRun({
        agentId: source.agentId,
        actingUserId: actor.id,
        prompt: revisionPrompt({ version: input.version, feedback: input.feedback, by: actor.name, comments }),
        context: revisionContext(source, { reviewId, version: input.version, feedback }),
        idempotencyKey: `result-review:${reviewId}:${input.requestId ?? randomUUID()}`,
        ...(input.longFlow ? { longFlow: input.longFlow } : {}),
      }));
    } catch (err) {
      await this.revisionFailed(reviewId, null);
      throw err;
    }
    await this.#ctx.db`
      UPDATE agent_result_reviews SET revision_run_id = ${runId}, updated_at = now()
      WHERE id = ${reviewId} AND status = 'revising' AND revision_run_id IS NULL`;
    await this.#ctx.audit({ orgId, actor: { kind: 'user', id: actor.id }, action: 'agent.result.revision_requested', target: reviewId, data: { version: input.version, runId } });
    await this.#emit(reviewId);
    const run = await repo.getRun(this.#ctx.db, runId);
    if (run && ['succeeded', 'failed', 'cancelled'].includes(run.status)) await this.#afterRevisionRun(reviewId, runId);
    return { review: (await this.get(reviewId, actor, orgId))!, runId };
  }

  async #afterRevisionRun(reviewId: Id, runId: Id): Promise<void> {
    const row = await this.#reviewRow(this.#ctx.db, reviewId);
    if (row?.status === 'revising' && row.revisionRunId === runId) await this.revisionFailed(reviewId, runId);
  }

  async merge(reviewId: Id, actor: ReviewActor, orgId: Id, version: number): Promise<ResultReview> {
    const { row, latest } = await this.#acceptable(reviewId, actor, orgId, version);
    const versionCount = latest.version;
    if (!canMergeResult({ status: row.status, acceptedVersion: row.acceptedVersion, latestVersion: versionCount })) refuse(sm('acceptLatestFirst'));
    const { db } = this.#ctx;
    if (!this.#git.isRepository(row.workspace)) throw new HttpError(410, 'gone', sm('workingDirectoryTaskNoLongerExists'));
    const device = parseDeviceWorkspace(row.workspace) !== null;
    const where = parseDeviceWorkspace(row.workspace);
    if (where && !this.#ctx.services.optional('runners')?.supportsFeature(where.deviceId, 'review_parent')) refuse(sm('deviceCoreNeedsUpdateForMerge'));
    const merged = await this.#locks.run(row.workspace, async () => {
      const [active] = await db<{ id: Id }[]>`SELECT id FROM agent_runs WHERE cwd = ${row.workspace} AND status IN ${db(ACTIVE_RUN_STATUSES)} LIMIT 1`;
      if (active) refuse(sm('agentWorkingInDirectory'));
      const [claimed] = await db<{ id: Id }[]>`
        UPDATE agent_result_reviews SET status = 'merging', updated_at = now()
        WHERE id = ${reviewId} AND status = 'accepted' AND accepted_version = ${version}
          AND (SELECT max(version) FROM agent_result_versions WHERE review_id = ${reviewId}) = ${version}
        RETURNING id`;
      if (!claimed) refuse((await this.#reviewRow(db, reviewId))?.status === 'merged' ? sm('versionAlreadyOnBranch') : sm('acceptLatestFirst'));
      try {
        return await this.#commitAccepted(row, latest, actor, version, device);
      } catch (err) {
        await db`UPDATE agent_result_reviews SET status = 'accepted', updated_at = now() WHERE id = ${reviewId} AND status = 'merging'`;
        throw err;
      }
    });
    await this.#ctx.audit({ orgId, actor: { kind: 'user', id: actor.id }, action: 'agent.result.merged', target: reviewId, data: { version, commit: merged.sha, pushed: merged.pushed } });
    await this.#emit(reviewId);
    return (await this.get(reviewId, actor, orgId))!;
  }

  async #commitAccepted(row: ReviewRow, latest: VersionRow, actor: ReviewActor, version: number, device: boolean): Promise<{ sha: string; branch: string } & PushOutcome> {
    const now = await this.#git.snapshot(row.workspace).catch((err: unknown) => {
      throw reviewGitHttpError(err);
    });
    if (now.tree !== latest.treeSha) refuse(sm('workingDirectoryChanged'));
    const branch = await this.#git.branchOf(row.workspace);
    if (!row.branch || branch !== row.branch) refuse(sm('workingDirectoryNotOnReview', { branch: row.branch ?? '?' }));
    if (!device && !(await this.#git.isAncestor(row.workspace, `${row.baseSha}^`, now.head).catch(() => false))) refuse(sm('workingDirectoryNotOnReview', { branch: row.branch ?? '?' }));
    const unreviewed = () => refuse(sm('resultHasUnreviewedChanges'));
    const reviewedTree = await this.#git.treeOf(row.workspace, row.baseSha).catch(() => null);
    const parent = (await this.#trustedParent(row, now.head, device, reviewedTree)) ?? unreviewed();
    const message = `${row.agentName}: result v${version} (accepted by ${actor.name})\n\nHive5 result review ${row.id}`;
    const commit = await this.#git.commitToBranch(row.workspace, { tree: latest.treeSha, message, branch: row.branch, parent }).catch((err: unknown) => {
      throw reviewGitHttpError(err);
    });
    if (!commit.parent || (await this.#git.treeOf(row.workspace, commit.parent).catch(() => null)) !== reviewedTree) unreviewed();
    const outcome = await pushAccepted(this.#ctx, this.#git, row, commit, latest.runId);
    const [recorded] = await this.#ctx.db<{ id: Id }[]>`
      UPDATE agent_result_reviews SET status = 'merged', merged_at = now(), merged_by = ${actor.id}, merge_sha = ${commit.sha}, merge_branch = ${commit.branch},
        merge_pushed = ${outcome.pushed}, merge_url = ${outcome.url}, merge_error = ${outcome.pushError}, updated_at = now()
      WHERE id = ${row.id} AND status = 'merging'
      RETURNING id`;
    if (!recorded) refuse(sm('mergeNotRecorded', { commit: commit.sha.slice(0, 12) }));
    return { ...commit, ...outcome };
  }

  async #recoverInterruptedMerges(): Promise<void> {
    await this.#ctx.db`UPDATE agent_result_reviews SET status = 'accepted', updated_at = now() WHERE status = 'merging' AND updated_at < now() - interval '10 minutes'`;
  }

  async #trustedParent(row: ReviewRow, head: string, device: boolean, reviewedTree: string | null): Promise<string | null> {
    if (!reviewedTree) return null;
    const { db } = this.#ctx;
    const merged = await db<{ mergeSha: string }[]>`
      SELECT merge_sha FROM agent_result_reviews
      WHERE workspace = ${row.workspace} AND merge_branch = ${row.branch} AND status = 'merged' AND merge_sha IS NOT NULL AND id <> ${row.id}
      ORDER BY merged_at DESC LIMIT 1`;
    const candidates: string[] = [];
    if (device) {
      const [first] = await db<{ baseSha: string }[]>`
        SELECT base_sha FROM agent_result_reviews WHERE workspace = ${row.workspace} AND branch = ${row.branch} ORDER BY created_at ASC LIMIT 1`;
      candidates.push(...merged.map((m) => m.mergeSha), `${(first ?? row).baseSha}^`);
    } else {
      const [start] = await db<{ startCommit: string }[]>`SELECT start_commit FROM agent_workspace_starts WHERE workspace = ${row.workspace}`;
      candidates.push(...merged.map((m) => m.mergeSha), ...(start ? [start.startCommit] : []));
    }
    for (const candidate of candidates) {
      if ((await this.#git.treeOf(row.workspace, candidate).catch(() => null)) !== reviewedTree) continue;
      if (!device && !(await this.#git.isAncestor(row.workspace, candidate, head).catch(() => false))) continue;
      return candidate;
    }
    return null;
  }

  async #emit(reviewId: Id): Promise<void> {
    const { db, bus, services } = this.#ctx;
    const row = await this.#reviewRow(db, reviewId);
    if (!row) return;
    const runs = await this.#runsOf(reviewId);
    const latest = await this.#latestVersion(db, reviewId);
    const channels = [...new Set(runs.map((r) => r.context.channelId).filter((c): c is Id => typeof c === 'string'))];
    const chat = services.optional('chat');
    const kinds = await Promise.all(channels.map((c) => chat?.getChannel(c).catch(() => null)));
    const direct = kinds.some((ch) => ch?.kind === 'dm' || ch?.kind === 'group_dm');
    const people = [...new Set(runs.flatMap((r) => [r.actingUserId, ...(r.executorUserId ? [r.executorUserId] : [])]))];
    await bus.emit(
      'agent.review.changed',
      { reviewId, orgId: row.orgId, runIds: runs.map((r) => r.id), status: row.status, latestVersion: latest?.version ?? 0 },
      { audience: direct ? { users: people } : { org: row.orgId } },
    );
  }
}

export function isReviewStarter(runs: readonly { actingUserId: Id; executorUserId?: Id | null; context: AgentRunContext }[], userId: Id): boolean {
  return runs.some((run) => !run.context.review && runParticipants(run).includes(userId));
}

export function reviewGitHttpError(err: unknown): unknown {
  if (!(err instanceof ReviewGitError)) return err;
  return err.code === 'device-unavailable' ? new HttpError(503, 'unavailable', err.message) : new HttpError(410, 'gone', err.message);
}

const CARRIED_CONTEXT_KEYS = ['projectId', 'taskId', 'workspace', 'channelId', 'threadId', 'conversationId', 'conversationKey', 'workflowRunId', 'acceptanceCriteria'] as const;

export function revisionContext(source: Pick<AgentRunDetails, 'id' | 'context' | 'runner'>, review: RunReviewContext): AgentRunContext {
  return { ...followUpContext(source), review };
}

export function followUpContext(source: Pick<AgentRunDetails, 'id' | 'context' | 'runner'>): AgentRunContext {
  const carried = Object.fromEntries(CARRIED_CONTEXT_KEYS.filter((key) => source.context[key] !== undefined).map((key) => [key, source.context[key]]));
  return { ...carried, runnerTarget: source.runner, resumeRunId: source.id };
}
