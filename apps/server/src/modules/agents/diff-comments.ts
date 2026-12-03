import { randomUUID } from 'node:crypto';
import {
  boundQuote,
  diffCommentsMessage,
  parseDeviceWorkspace,
  type DiffComment,
  type DiffCommentSentVia,
  type DiffCommentState,
  type DiffHunk,
  type DiffLineRange,
  type Id,
  type IsoDate,
  type RunWorktree,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { forbidden, HttpError, notFound, sm } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import * as repo from './repo.ts';
import { ReviewGit, ReviewGitError, reviewGitFor } from './review-git.ts';
import { followUpContext, type PromptComment, type ResultReviews, type ReviewActor, type ReviseRequest } from './reviews.ts';
import type { AgentRunDetails } from './types.ts';

/**
 * PLQ-431 line comments (see `packages/contracts/src/diff-comments.ts`).
 *
 * Comments are written on a result version of a review or on the live changes of a run's
 * worktree. The quoted lines come from the server's own diff (never from the client), so a
 * comment always names lines that really were in the change. A draft belongs to its author;
 * the composer sends drafts: through "Revise" on a review (`ResultReviews.revise`), as a steer of
 * the run in progress, as the run's next turn, or (from the chat composer) as a chat message.
 */

interface CommentRow {
  id: Id;
  orgId: Id;
  runId: Id;
  reviewId: Id | null;
  version: number | null;
  workspace: string;
  snapshot: string;
  base: string;
  path: string;
  side: 'old' | 'new';
  startLine: number;
  endLine: number;
  quote: string;
  body: string;
  authorId: Id;
  state: DiffCommentState;
  sentAt: IsoDate | null;
  sentVia: DiffCommentSentVia | null;
  sentRunId: Id | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

const COLS = `id, org_id, run_id, review_id, version, workspace, snapshot, base, path, side, start_line, end_line, quote, body, author_id, state, sent_at, sent_via, sent_run_id, created_at, updated_at`;
const ACTIVE_RUN = ['queued', 'running', 'blocked', 'waiting_for_runner'] as const;
const MAX_COMMENTS_PER_TARGET = 500;

type Anchor = DiffLineRange;

export interface DiffCommentsDeps {
  /** a steer of the run in progress (throws `not_steerable` when the run takes none) */
  steer(runId: Id, text: string, author: { id: Id; name: string }): Promise<void>;
  /** the run's next turn when its worktree has no review */
  start(request: ReviseRequest): Promise<{ runId: Id }>;
}

/** Lines `start..end` of one side of a file in its hunks: the quote of a comment (null: not in the diff). */
export function quoteOf(hunks: readonly DiffHunk[], anchor: Pick<Anchor, 'side' | 'start' | 'end'>): string | null {
  const lines: string[] = [];
  for (const hunk of hunks)
    for (const line of hunk.lines) {
      const no = anchor.side === 'old' ? line.oldNo : line.newNo;
      if (no !== null && no >= anchor.start && no <= anchor.end && (anchor.side === 'old' ? line.kind !== 'add' : line.kind !== 'del')) lines.push(line.text);
    }
  return lines.length ? boundQuote(lines) : null;
}

/**
 * Did the lines `start..end` of the old side of `hunks` change? Used with the diff from the
 * commented snapshot to the state now: a deleted line inside the range, or lines inserted between
 * two lines of it.
 */
export function rangeTouched(hunks: readonly DiffHunk[], start: number, end: number): boolean {
  for (const hunk of hunks) {
    let lastOld = hunk.oldStart - 1;
    for (const line of hunk.lines) {
      if (line.kind === 'del' && line.oldNo !== null && line.oldNo >= start && line.oldNo <= end) return true;
      if (line.kind === 'add' && lastOld >= start && lastOld < end) return true;
      if (line.oldNo !== null) lastOld = line.oldNo;
    }
  }
  return false;
}

export class DiffComments {
  readonly #ctx: ModuleContext;
  readonly #reviews: ResultReviews;
  readonly #git: ReviewGit;
  readonly #access: ReturnType<typeof createRunAccess>;
  #deps: DiffCommentsDeps | null = null;

  constructor(ctx: ModuleContext, reviews: ResultReviews, opts: { git?: ReviewGit } = {}) {
    this.#ctx = ctx;
    this.#reviews = reviews;
    this.#git = opts.git ?? reviewGitFor(ctx);
    this.#access = createRunAccess(ctx);
  }

  setDeps(deps: DiffCommentsDeps): void {
    this.#deps = deps;
  }

  #assertHuman(actor: ReviewActor): void {
    if (actor.client === 'api') throw forbidden(sm('diffCommentsOnlyByPerson'));
  }

  // ---- reading ---------------------------------------------------------------------------------

  async #readableRun(runId: Id, viewer: ReviewActor, orgId: Id): Promise<AgentRunDetails> {
    const run = await repo.getRun(this.#ctx.db, runId);
    if (!run || run.orgId !== orgId || !(await this.#access.canRead(viewer.id, run))) throw notFound(sm('runNotFound'));
    return run;
  }

  /**
   * the run's worktree: a server git repository, or (PLQ-572) the device repository the device took
   * the run's snapshot in (`device:<id>:<path>`); other device runs have none on record
   */
  #localCwd(run: AgentRunDetails): string | null {
    if (!run.cwd) return null;
    if (run.runner.startsWith('device:') !== Boolean(parseDeviceWorkspace(run.cwd))) return null;
    return this.#git.isRepository(run.cwd) ? run.cwd : null;
  }

  hasWorktree(run: AgentRunDetails): boolean {
    return this.#localCwd(run) !== null;
  }

  async #liveBase(run: AgentRunDetails, cwd: string): Promise<{ base: string; kind: NonNullable<RunWorktree['base']>; reviewId: Id | null; latestVersion: number | null }> {
    const open = await this.#reviews.openFor(run.orgId, cwd);
    if (open) return { base: open.baseSha, kind: 'review', reviewId: open.id, latestVersion: open.latestVersion };
    const [row] = await this.#ctx.db<{ startCommit: string | null }[]>`SELECT start_commit FROM agent_runs WHERE id = ${run.id}`;
    if (row?.startCommit && (await this.#git.hasCommit(cwd, row.startCommit))) return { base: row.startCommit, kind: 'turn', reviewId: null, latestVersion: null };
    const snap = await this.#git.snapshot(cwd);
    return { base: snap.head, kind: 'head', reviewId: null, latestVersion: null };
  }

  /** The live changes of a run's worktree (the "File changes" panel). */
  async worktree(runId: Id, viewer: ReviewActor, orgId: Id): Promise<RunWorktree> {
    const run = await this.#readableRun(runId, viewer, orgId);
    const checkedAt = new Date().toISOString();
    const empty = { runId, base: null, reviewId: null, latestVersion: null, files: [], truncated: false, checkedAt };
    const cwd = this.#localCwd(run);
    if (!cwd && run.runner.startsWith('device:'))
      return { ...empty, available: false, reason: 'The agent works on a device outside a mapped repository; the changes are visible there, not on the server.' };
    if (!cwd) return { ...empty, available: false, reason: 'This run does not work in a git repository on the server; there are no file changes to show.' };
    try {
      const live = await this.#liveBase(run, cwd);
      const snap = await this.#git.snapshot(cwd);
      const diff = await this.#git.diff(cwd, live.base, snap.tree);
      return { runId, available: true, reason: null, base: live.kind, reviewId: live.reviewId, latestVersion: live.latestVersion, ...diff, checkedAt };
    } catch (err) {
      if (err instanceof ReviewGitError) return { ...empty, available: false, reason: err.message };
      throw err;
    }
  }

  async #rows(where: { reviewId: Id } | { runId: Id }, viewerId: Id): Promise<CommentRow[]> {
    const { db } = this.#ctx;
    return 'reviewId' in where
      ? db<
          CommentRow[]
        >`SELECT ${db.unsafe(COLS)} FROM agent_diff_comments WHERE review_id = ${where.reviewId} AND (state = 'sent' OR author_id = ${viewerId}) ORDER BY created_at LIMIT ${MAX_COMMENTS_PER_TARGET}`
      : db<
          CommentRow[]
        >`SELECT ${db.unsafe(COLS)} FROM agent_diff_comments WHERE run_id = ${where.runId} AND version IS NULL AND (state = 'sent' OR author_id = ${viewerId}) ORDER BY created_at LIMIT ${MAX_COMMENTS_PER_TARGET}`;
  }

  /** Comments of a review (every version); drafts only the viewer's own. */
  async listForReview(reviewId: Id, viewer: ReviewActor, orgId: Id): Promise<DiffComment[]> {
    const review = await this.#reviews.access(reviewId, viewer.id, orgId);
    if (!review) throw notFound(sm('resultReviewNotFound'));
    const latest = review.versions.at(-1);
    const rows = await this.#rows({ reviewId }, viewer.id);
    return this.#toWire(rows, review.workspace, latest ? { tree: latest.commitSha, version: latest.version } : null);
  }

  /** Comments on the live changes of a run's worktree. */
  async listForRun(runId: Id, viewer: ReviewActor, orgId: Id): Promise<DiffComment[]> {
    const run = await this.#readableRun(runId, viewer, orgId);
    const rows = await this.#rows({ runId }, viewer.id);
    const cwd = this.#localCwd(run);
    const now = cwd && rows.length ? await this.#git.snapshot(cwd).catch(() => null) : null;
    return this.#toWire(rows, cwd, now ? { tree: now.tree, version: null } : null);
  }

  /**
   * Wire form with `outdated`: the commented lines changed between the comment's snapshot and
   * `now` (the latest version, or the worktree as it is). Comments on that same state are current.
   */
  async #toWire(rows: CommentRow[], cwd: string | null, now: { tree: string; version: number | null } | null): Promise<DiffComment[]> {
    const names = await repo.userNames(
      this.#ctx.db,
      rows.map((r) => r.authorId),
    );
    const diffs = new Map<string, Promise<DiffHunk[] | null>>();
    const hunks = (from: string, path: string) => {
      const key = `${from}\0${path}`;
      let found = diffs.get(key);
      if (!found) {
        // PLQ-572: an offline device says nothing about the lines (not "outdated")
        found =
          cwd && now ? this.#git.pathHunks(cwd, from, now.tree, path).catch((err: unknown) => (err instanceof ReviewGitError && err.code === 'device-unavailable' ? [] : null)) : Promise.resolve(null);
        diffs.set(key, found);
      }
      return found;
    };
    return Promise.all(
      rows.map(async (r): Promise<DiffComment> => {
        let outdated = false;
        const current = now && (now.version === null ? false : r.version === now.version);
        if (now && !current && cwd) {
          const h = await hunks(r.snapshot, r.path);
          outdated = h === null ? true : r.side === 'old' ? h.length > 0 : rangeTouched(h, r.startLine, r.endLine);
        }
        return {
          id: r.id,
          runId: r.runId,
          reviewId: r.reviewId,
          version: r.version,
          path: r.path,
          side: r.side,
          start: r.startLine,
          end: r.endLine,
          quote: r.quote,
          body: r.body,
          author: { id: r.authorId, name: names.get(r.authorId) ?? null },
          state: r.state,
          sentAt: r.sentAt,
          sentVia: r.sentVia,
          sentRunId: r.sentRunId,
          outdated,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        };
      }),
    );
  }

  // ---- writing ---------------------------------------------------------------------------------

  async #insert(input: {
    orgId: Id;
    runId: Id;
    reviewId: Id | null;
    version: number | null;
    workspace: string;
    snapshot: string;
    base: string;
    anchor: Anchor;
    quote: string;
    body: string;
    authorId: Id;
  }): Promise<Id> {
    const [row] = await this.#ctx.db<{ id: Id }[]>`
      INSERT INTO agent_diff_comments (org_id, run_id, review_id, version, workspace, snapshot, base, path, side, start_line, end_line, quote, body, author_id)
      VALUES (${input.orgId}, ${input.runId}, ${input.reviewId}, ${input.version}, ${input.workspace}, ${input.snapshot}, ${input.base}, ${input.anchor.path}, ${input.anchor.side},
        ${input.anchor.start}, ${input.anchor.end}, ${input.quote}, ${input.body}, ${input.authorId})
      RETURNING id`;
    return row!.id;
  }

  async #quote(cwd: string, base: string, snapshot: string, anchor: Anchor): Promise<string> {
    const h = await this.#git.pathHunks(cwd, base, snapshot, anchor.path).catch((err: unknown) => {
      if (err instanceof ReviewGitError && err.code === 'device-unavailable') throw new HttpError(503, 'unavailable', err.message);
      throw new HttpError(410, 'gone', err instanceof Error ? `Could not read the changes: ${err.message.slice(0, 200)}` : 'Could not read the changes');
    });
    const quote = h ? quoteOf(h, anchor) : null;
    if (quote === null) throw new HttpError(400, 'validation_failed', sm('theseLinesNotChangesRefreshView'));
    return quote;
  }

  async createOnVersion(reviewId: Id, actor: ReviewActor, orgId: Id, input: Anchor & { version: number; body: string }): Promise<DiffComment> {
    this.#assertHuman(actor);
    const review = await this.#reviews.access(reviewId, actor.id, orgId);
    if (!review) throw notFound(sm('resultReviewNotFound'));
    const version = review.versions.find((v) => v.version === input.version);
    if (!version) throw notFound(sm('noSuchVersion'));
    if (!this.#git.isRepository(review.workspace)) throw new HttpError(410, 'gone', sm('workingDirectoryTaskNoLongerExists'));
    const quote = await this.#quote(review.workspace, review.baseSha, version.commitSha, input);
    const id = await this.#insert({
      orgId,
      runId: version.runId,
      reviewId,
      version: version.version,
      workspace: review.workspace,
      snapshot: version.commitSha,
      base: review.baseSha,
      anchor: input,
      quote,
      body: input.body,
      authorId: actor.id,
    });
    return (await this.listForReview(reviewId, actor, orgId)).find((c) => c.id === id)!;
  }

  async createOnRun(runId: Id, actor: ReviewActor, orgId: Id, input: Anchor & { body: string }): Promise<DiffComment> {
    this.#assertHuman(actor);
    const run = await this.#readableRun(runId, actor, orgId);
    const cwd = this.#localCwd(run);
    if (!cwd) throw new HttpError(410, 'gone', sm('runNoWorkingDirectoryRepositoryServer'));
    const live = await this.#liveBase(run, cwd);
    const snap = await this.#git.snapshot(cwd);
    const quote = await this.#quote(cwd, live.base, snap.tree, input);
    const id = await this.#insert({ orgId, runId, reviewId: null, version: null, workspace: cwd, snapshot: snap.tree, base: live.base, anchor: input, quote, body: input.body, authorId: actor.id });
    return (await this.listForRun(runId, actor, orgId)).find((c) => c.id === id)!;
  }

  async #ownDraft(id: Id, actor: ReviewActor, orgId: Id): Promise<CommentRow> {
    this.#assertHuman(actor);
    const { db } = this.#ctx;
    const [row] = await db<CommentRow[]>`SELECT ${db.unsafe(COLS)} FROM agent_diff_comments WHERE id = ${id} AND org_id = ${orgId}`;
    if (!row || row.authorId !== actor.id) throw notFound(sm('commentNotFound'));
    if (row.state !== 'draft') throw new HttpError(409, 'conflict', sm('commentAlreadySentAgentCannotChanged'));
    return row;
  }

  async update(id: Id, actor: ReviewActor, orgId: Id, body: string): Promise<DiffComment> {
    const row = await this.#ownDraft(id, actor, orgId);
    await this.#ctx.db`UPDATE agent_diff_comments SET body = ${body}, updated_at = now() WHERE id = ${id} AND state = 'draft'`;
    const list = row.reviewId ? await this.listForReview(row.reviewId, actor, orgId) : await this.listForRun(row.runId, actor, orgId);
    return list.find((c) => c.id === id)!;
  }

  async remove(id: Id, actor: ReviewActor, orgId: Id): Promise<void> {
    await this.#ownDraft(id, actor, orgId);
    await this.#ctx.db`DELETE FROM agent_diff_comments WHERE id = ${id} AND state = 'draft'`;
  }

  // ---- sending ---------------------------------------------------------------------------------

  /**
   * The sender's drafts among `ids` that belong to `scope` (a review: its versions and the live
   * comments of its worktree; a run: its live comments), with `outdated`, in the order given.
   */
  async drafts(ids: readonly Id[], actor: ReviewActor, orgId: Id, scope: { reviewId: Id; workspace: string } | { runId: Id }): Promise<DiffComment[]> {
    if (!ids.length) return [];
    const { db } = this.#ctx;
    const rows = await db<CommentRow[]>`SELECT ${db.unsafe(COLS)} FROM agent_diff_comments WHERE id = ANY(${[...ids]}::uuid[]) AND org_id = ${orgId} AND author_id = ${actor.id}`;
    const inScope = (r: CommentRow) => ('reviewId' in scope ? r.reviewId === scope.reviewId || (r.version === null && r.workspace === scope.workspace) : r.runId === scope.runId && r.version === null);
    const found = new Map(rows.filter(inScope).map((r) => [r.id, r]));
    if (found.size !== new Set(ids).size) throw notFound(sm('oneCommentsNotFoundRefreshView'));
    if ([...found.values()].some((r) => r.state !== 'draft')) throw new HttpError(409, 'conflict', sm('oneCommentsAlreadySentRefreshView'));
    const lists = new Map<string, Promise<DiffComment[]>>();
    const listOf = (r: CommentRow) => {
      const key = r.reviewId ? `review:${r.reviewId}` : `run:${r.runId}`;
      let list = lists.get(key);
      if (!list) {
        list = r.reviewId ? this.listForReview(r.reviewId, actor, orgId) : this.listForRun(r.runId, actor, orgId);
        lists.set(key, list);
      }
      return list;
    };
    return Promise.all([...new Set(ids)].map(async (id) => (await listOf(found.get(id)!)).find((c) => c.id === id)!));
  }

  async markSent(ids: readonly Id[], authorId: Id, sent: { via: DiffCommentSentVia; runId: Id | null; messageId?: Id }): Promise<void> {
    if (!ids.length) return;
    await this.#ctx.db`
      UPDATE agent_diff_comments SET state = 'sent', sent_at = now(), sent_via = ${sent.via}, sent_run_id = ${sent.runId}, sent_message_id = ${sent.messageId ?? null}, updated_at = now()
      WHERE id = ANY(${[...ids]}::uuid[]) AND author_id = ${authorId} AND state = 'draft'`;
  }

  /**
   * The worktree panel's composer: while the run works, a steer (if the run takes steers); after
   * it, the next turn; through "Revise" when the worktree has a review with a version (same
   * session, caller pays, acceptance withdrawn), else a resumed turn of the same run.
   */
  async sendForRun(
    runId: Id,
    actor: ReviewActor,
    orgId: Id,
    input: { commentIds: Id[]; text: string; requestId?: string | undefined },
  ): Promise<{ mode: 'turn' | 'steer'; runId: Id; comments: DiffComment[] }> {
    this.#assertHuman(actor);
    if (!this.#deps) throw new HttpError(503, 'unavailable', sm('runningAgentsUnavailable'));
    const run = await this.#readableRun(runId, actor, orgId);
    const cwd = this.#localCwd(run);
    const open = cwd ? await this.#reviews.openFor(orgId, cwd) : null;
    const comments = await this.drafts(input.commentIds, actor, orgId, open && cwd ? { reviewId: open.id, workspace: cwd } : { runId });
    const ids = comments.map((c) => c.id);
    const done = async (mode: 'turn' | 'steer', target: Id) => {
      await this.markSent(ids, actor.id, { via: mode, runId: target });
      const after = await this.listForRun(runId, actor, orgId);
      return { mode, runId: target, comments: after.filter((c) => ids.includes(c.id)) };
    };

    if ((ACTIVE_RUN as readonly string[]).includes(run.status)) {
      if (run.actingUserId !== actor.id) throw forbidden(sm('agentWorkingAnotherPersonNowOnly'));
      try {
        await this.#deps.steer(run.id, diffCommentsMessage(input.text, comments), { id: actor.id, name: actor.name });
      } catch (err) {
        if (err instanceof HttpError && err.code === 'not_steerable') throw new HttpError(409, 'not_steerable', sm('runDoesNotAcceptSteeringDuring'));
        throw err;
      }
      return done('steer', run.id);
    }

    if (open?.latestVersion) {
      const out = await this.#reviews.revise(open.id, actor, orgId, { version: open.latestVersion, feedback: input.text, comments: comments.map(promptOf), requestId: input.requestId });
      return done('turn', out.runId);
    }

    const started = await this.#deps.start({
      agentId: run.agentId,
      // D9 / PLQ-414: the person who sends the comments runs (and pays for) the turn
      actingUserId: actor.id,
      prompt: diffCommentsMessage(input.text, comments),
      context: followUpContext(run),
      idempotencyKey: `diff-comments:${run.id}:${input.requestId ?? randomUUID()}`,
    });
    await this.#ctx.audit({ orgId, actor: { kind: 'user', id: actor.id }, action: 'agent.diff_comments.sent', target: run.id, data: { runId: started.runId, comments: ids.length } });
    return done('turn', started.runId);
  }

  /** The chat composer sent the comment tokens in a message of the sender: record them as sent. */
  async markSentViaChat(actor: ReviewActor, orgId: Id, input: { commentIds: Id[]; chatMessageId: Id }): Promise<void> {
    this.#assertHuman(actor);
    const chat = this.#ctx.services.optional('chat');
    const message = chat ? await chat.getMessage(input.chatMessageId).catch(() => null) : null;
    if (!message || message.author.kind !== 'user' || message.author.id !== actor.id) throw notFound(sm('messageNotFound'));
    const { db } = this.#ctx;
    const rows = await db<{ id: Id }[]>`SELECT id FROM agent_diff_comments WHERE id = ANY(${input.commentIds}::uuid[]) AND org_id = ${orgId} AND author_id = ${actor.id} AND state = 'draft'`;
    await this.markSent(
      rows.map((r) => r.id),
      actor.id,
      { via: 'chat', runId: null, messageId: input.chatMessageId },
    );
  }
}

export function promptOf(c: DiffComment): PromptComment {
  return { path: c.path, side: c.side, start: c.start, end: c.end, quote: c.quote, body: c.body, version: c.version, outdated: c.outdated };
}
