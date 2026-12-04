import { randomUUID } from 'node:crypto';
import type {
  Actor,
  AgentRunResult,
  Channel,
  ChannelBoard,
  CreateTaskInput,
  HiveNotification,
  Id,
  JsonObject,
  Project,
  RunProvenance,
  RunStatus,
  Task,
  TaskContext,
  TaskLink,
  TasksService,
  UpdateTaskInput,
  WorkflowRun,
} from '@hive/contracts';
import { DEFAULT_TASK_BOARD_NAME } from '@hive/contracts';
import type { ModuleContext, Queryable, Localizable, ServerLocale } from '../../sdk.ts';
import { badRequest, forbidden, HttpError, notFound, sm, renderLocalizable, renderServerMessage } from '../../sdk.ts';
import { BOARD_SLUG_RE, boardSlugFromName, defaultColumns, MAX_BOARDS, normalizeColumns, positionAt, POSITION_STEP, renumbered, statusOnBoard, taskKeyPrefix } from './board.ts';
import { buildAgentPrompt } from './prompt.ts';
import {
  actorCols,
  BOARD_COLS,
  cleanLabels,
  COLUMN_COLS,
  rowToActivity,
  rowToBoard,
  rowToColumn,
  rowToComment,
  rowToTask,
  sameActor,
  sameLabels,
  TASK_COLS,
  type ActivityRow,
  type BoardRow,
  type ColumnRow,
  type CommentRow,
  type TaskRow,
} from './repo.ts';
import type { AssignAgentInput, CreateFromConversationInput, MoveTaskInput, TaskActivity, TaskActivityKind, TaskAgentRun, TaskBoard, TaskColumn, TaskComment, TaskFilter } from './types.ts';

export type UpdateOrigin = 'hive' | 'linear' | 'internal';

export interface UpdateOptions {
  /** who triggered the change: 'linear' = applied from a Linear sync (never pushed back) */
  origin?: UpdateOrigin;
  /** skip activity entries (internal bookkeeping such as context.agentRuns) */
  silent?: boolean;
}

export interface CreateOptions {
  origin?: UpdateOrigin;
  /** explicit position (otherwise appended at the end of the column) */
  position?: number;
}

export interface BoardInput {
  name?: string;
  slug?: string;
  description?: string;
  team?: string | null;
  /** PLQ-453 (D36): repositories of the project this board's work usually goes to */
  defaultRepoIds?: Id[];
  /** PLQ-456 (D36): Linear team key (ENG) or id whose issues land on this board; null unlinks */
  linearTeam?: string | null;
}

/** PLQ-456: a Linear team key or id as stored on a board */
export const LINEAR_TEAM_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** PLQ-453: at most this many default repositories per board */
export const MAX_BOARD_REPOS = 20;

export type AfterUpdateHook = (event: { task: Task; previous: Task; changes: (keyof Task)[]; actor: Actor; origin: UpdateOrigin }) => Promise<void>;

export interface TasksServiceImpl extends TasksService {
  updateTask(taskId: Id, patch: UpdateTaskInput, actor: Actor, options?: UpdateOptions): Promise<Task>;
  createTask(input: CreateTaskInput, actor: Actor, options?: CreateOptions): Promise<Task>;
  setColumns(
    projectId: Id,
    columns: { key?: string | null; name: string; color?: string | null; isDone?: boolean }[],
    actor: Actor,
    options?: { moveTo?: string; boardId?: Id },
  ): Promise<TaskColumn[]>;
  getBoard(boardId: Id): Promise<TaskBoard | null>;
  /** PLQ-459 (D36): set (board id) or clear (null) a team channel's default board */
  setChannelBoard(channelId: Id, boardId: Id | null, actor: Actor): Promise<ChannelBoard | null>;
  /** PLQ-459: `chat.channel.updated`: drops a default board of a project the channel left */
  onChannelUpdated(channel: Pick<Channel, 'id' | 'orgId' | 'projectId'>): Promise<void>;
  /** PLQ-485 (D42): create the default board and columns of a new project in its creator's language */
  seedProject(projectId: Id, createdBy: Id | null): Promise<void>;
  createBoard(projectId: Id, input: BoardInput & { name: string; copyColumnsFrom?: Id | null }, actor: Actor): Promise<TaskBoard>;
  updateBoard(boardId: Id, patch: BoardInput & { isDefault?: true }, actor: Actor): Promise<TaskBoard>;
  /** set the order of the project's boards (every board id once) */
  reorderBoards(projectId: Id, boardIds: Id[], actor: Actor): Promise<TaskBoard[]>;
  /** delete a board; its tasks move to `moveTo` (default: the default board) keeping their numbers */
  deleteBoard(boardId: Id, options: { moveTo?: Id }, actor: Actor): Promise<{ moved: number; to: TaskBoard }>;
  updateComment(commentId: Id, body: string, actor: Actor): Promise<TaskComment>;
  deleteComment(commentId: Id, actor: Actor): Promise<void>;
  getComment(commentId: Id): Promise<TaskComment | null>;
  recordActivity(task: Pick<Task, 'id' | 'orgId' | 'projectId' | 'boardId'>, actor: Actor, kind: TaskActivityKind, data?: JsonObject, db?: Queryable): Promise<TaskActivity>;
  taskKey(task: Pick<Task, 'projectId' | 'number'>): Promise<string>;
  finishAgentRun(runId: Id, result: { status: RunStatus; result: string | null; error: string | null }): Promise<void>;
  onWorkflowRunUpdated(run: WorkflowRun): Promise<void>;
  onAfterUpdate(hook: AfterUpdateHook): () => void;
  findBySource(orgId: Id, kind: Task['source']['kind'], externalId: string): Promise<Task | null>;
  /** create a task, or return the open task with the same `dedupeKey` (race-free per org+key) */
  createTaskDeduped(input: CreateTaskInput & { dedupeKey: string }, actor: Actor, options?: CreateOptions): Promise<{ task: Task; reused: boolean }>;
  /** latest task created with the key (`openOnly`: only when it is not in a done column) */
  findTaskByDedupeKey(orgId: Id, key: string, opts?: { openOnly?: boolean }): Promise<Task | null>;
  isTombstoned(orgId: Id, kind: Task['source']['kind'], externalId: string): Promise<boolean>;
  /** resolves when background work (hooks, agent bookkeeping) has settled (for tests) */
  idle(): Promise<void>;
}

const TERMINAL_RUN: RunStatus[] = ['succeeded', 'failed', 'cancelled'];
const TERMINAL_WORKFLOW: WorkflowRun['status'][] = ['succeeded', 'failed', 'cancelled'];

const PRIORITIES = new Set(['none', 'low', 'medium', 'high', 'urgent']);

export function createTasksService(ctx: ModuleContext): TasksServiceImpl {
  const { db, bus, log } = ctx;
  const hooks = new Set<AfterUpdateHook>();
  const pending = new Set<Promise<unknown>>();

  const background = (label: string, fn: () => Promise<unknown>) => {
    const p: Promise<void> = fn()
      .then(() => undefined)
      .catch((err: unknown) => log.error({ err }, `tasks: ${label} failed`))
      .finally(() => pending.delete(p));
    pending.add(p);
  };

  const audience = (projectId: Id) => ({ audience: { project: projectId } });

  /** PLQ-485 (D42): each person gets the notification in their own language */
  async function notify(userIds: Id[], n: { title: Localizable; body: Localizable; link: string }): Promise<void> {
    for (const userId of new Set(userIds)) {
      const locale = await ctx.identity.localeOf(userId);
      const notification: HiveNotification = {
        id: randomUUID(),
        kind: 'task',
        createdAt: new Date().toISOString(),
        title: renderLocalizable(locale, n.title),
        body: renderLocalizable(locale, n.body),
        link: n.link,
      };
      await bus.emit('notification', { notification }, { audience: { users: [userId] } });
    }
  }

  async function loadRow(q: Queryable, taskId: Id, lock = false): Promise<TaskRow | null> {
    const rows = lock
      ? await q.unsafe<TaskRow[]>(`SELECT ${TASK_COLS} FROM tasks WHERE id = $1 FOR UPDATE`, [taskId])
      : await q.unsafe<TaskRow[]>(`SELECT ${TASK_COLS} FROM tasks WHERE id = $1`, [taskId]);
    return rows[0] ?? null;
  }

  /** new projects whose default board is being seeded right now (PLQ-490) */
  const seedingProjects = new Map<Id, Promise<void>>();

  async function requireProject(projectId: Id, orgId?: Id): Promise<Project> {
    // PLQ-490: a new project's default board is being seeded in its creator's language right now:
    // wait for it, so a first access that comes in meanwhile does not create it in English
    await seedingProjects.get(projectId)?.catch(() => {});
    const project = await ctx.identity.getProject(projectId);
    if (!project || (orgId && project.orgId !== orgId)) throw notFound(sm('projectNotFound'));
    return project;
  }

  async function selectBoards(q: Queryable, projectId: Id): Promise<TaskBoard[]> {
    const rows = await q.unsafe<BoardRow[]>(`SELECT ${BOARD_COLS} FROM task_boards WHERE project_id = $1 ORDER BY position, created_at`, [projectId]);
    return rows.map(rowToBoard);
  }

  /**
   * Boards of a project; a project without one (created after migration 405) gets the default board
   * on first access. PLQ-485 (D42): its name is in
   * `locale` (the project creator's language when seeded on `project.created`, else English). The
   * slug stays `glowna` (the stable slug of every default board since migration 405).
   */
  async function ensureBoards(q: Queryable, project: Pick<Project, 'id' | 'orgId'>, locale: ServerLocale = 'en'): Promise<TaskBoard[]> {
    let boards = await selectBoards(q, project.id);
    if (boards.length === 0) {
      const name = locale === 'en' ? DEFAULT_TASK_BOARD_NAME : renderServerMessage(locale, sm('seed.defaultBoardName'));
      await q`
        INSERT INTO task_boards (org_id, project_id, name, slug, position, is_default)
        VALUES (${project.orgId}, ${project.id}, ${name}, 'glowna', 0, true)
        ON CONFLICT DO NOTHING`;
      boards = await selectBoards(q, project.id);
    }
    return boards;
  }

  /** `boardId` of the project, or its default board when absent. */
  async function resolveBoard(q: Queryable, project: Pick<Project, 'id' | 'orgId'>, boardId?: Id | null): Promise<TaskBoard> {
    const boards = await ensureBoards(q, project);
    if (boardId) {
      const board = boards.find((b) => b.id === boardId);
      if (!board) throw badRequest(sm('boardNotFoundProject'));
      return board;
    }
    return boards.find((b) => b.isDefault) ?? boards[0]!;
  }

  async function selectColumns(q: Queryable, boardId: Id): Promise<TaskColumn[]> {
    const rows = await q.unsafe<ColumnRow[]>(`SELECT ${COLUMN_COLS} FROM task_columns WHERE board_id = $1 ORDER BY position, created_at`, [boardId]);
    return rows.map(rowToColumn);
  }

  async function insertColumns(
    q: Queryable,
    board: Pick<TaskBoard, 'id' | 'orgId' | 'projectId'>,
    specs: readonly { key: string; name: string; color: string | null; isDone: boolean }[],
  ): Promise<void> {
    for (const [i, c] of specs.entries()) {
      await q`
        INSERT INTO task_columns (org_id, project_id, board_id, key, name, color, position, is_done)
        VALUES (${board.orgId}, ${board.projectId}, ${board.id}, ${c.key}, ${c.name}, ${c.color}, ${i}, ${c.isDone})
        ON CONFLICT (board_id, key) DO NOTHING`;
    }
  }

  /** Columns of a board (the default ones are created on first access, named in `locale`). */
  async function ensureColumns(q: Queryable, board: Pick<TaskBoard, 'id' | 'orgId' | 'projectId'>, locale: ServerLocale = 'en'): Promise<TaskColumn[]> {
    let columns = await selectColumns(q, board.id);
    if (columns.length === 0) {
      await insertColumns(q, board, defaultColumns(locale));
      columns = await selectColumns(q, board.id);
    }
    return columns;
  }

  async function columnsOf(projectId: Id, boardId?: Id): Promise<TaskColumn[]> {
    const project = await requireProject(projectId);
    return ensureColumns(db, await resolveBoard(db, project, boardId));
  }

  async function listBoards(projectId: Id): Promise<TaskBoard[]> {
    return ensureBoards(db, await requireProject(projectId));
  }

  async function getBoard(boardId: Id): Promise<TaskBoard | null> {
    const rows = await db.unsafe<BoardRow[]>(`SELECT ${BOARD_COLS} FROM task_boards WHERE id = $1`, [boardId]);
    return rows[0] ? rowToBoard(rows[0]) : null;
  }

  // ---- PLQ-459 (D36): a channel's default board --------------------------------------------

  async function getChannelBoard(channelId: Id): Promise<ChannelBoard | null> {
    const [row] = await db<{ channelId: Id; boardId: Id; projectId: Id; boardName: string }[]>`
      SELECT cb.channel_id, cb.board_id, b.project_id, b.name AS board_name
      FROM task_channel_boards cb JOIN task_boards b ON b.id = cb.board_id
      WHERE cb.channel_id = ${channelId}`;
    return row ? { channelId: row.channelId, boardId: row.boardId, projectId: row.projectId, boardName: row.boardName } : null;
  }

  /**
   * The board a task coming from `channelId` lands on when no board was chosen: the channel's
   * default board, only when it belongs to the task's project (a channel of another project, or
   * a board of another project, never moves a task across projects).
   */
  async function channelBoardFor(projectId: Id, channelId: Id | undefined): Promise<Id | undefined> {
    if (!channelId) return undefined;
    const found = await getChannelBoard(channelId);
    return found && found.projectId === projectId ? found.boardId : undefined;
  }

  async function setChannelBoard(channelId: Id, boardId: Id | null, actor: Actor): Promise<ChannelBoard | null> {
    const channel = await ctx.services.chat.getChannel(channelId);
    if (!channel) throw notFound(sm('channelNotFound'));
    if (channel.kind !== 'public' && channel.kind !== 'private') throw badRequest(sm('defaultBoardSetOnlyTeamChannel'));
    const previous = await getChannelBoard(channelId);
    if (boardId === null) {
      if (!previous) return null;
      await db`DELETE FROM task_channel_boards WHERE channel_id = ${channelId}`;
    } else {
      const board = await getBoard(boardId);
      if (!board || board.orgId !== channel.orgId) throw badRequest(sm('boardNotFoundOrganization'));
      if (channel.projectId && board.projectId !== channel.projectId) throw badRequest(sm('boardMustBelongChannelProject'));
      const project = await requireProject(board.projectId, channel.orgId);
      if (project.archivedAt) throw badRequest(sm('projectArchived'));
      if (previous?.boardId === boardId) return previous;
      const updatedBy = actor.kind === 'system' ? null : actor.id;
      await db`
        INSERT INTO task_channel_boards (channel_id, org_id, board_id, updated_by)
        VALUES (${channelId}, ${channel.orgId}, ${boardId}, ${updatedBy})
        ON CONFLICT (channel_id) DO UPDATE SET board_id = EXCLUDED.board_id, updated_by = EXCLUDED.updated_by`;
    }
    const next = await getChannelBoard(channelId);
    await bus.emit('task.channel_board.updated', { orgId: channel.orgId, channelId, board: next }, { audience: { channel: channelId } });
    await ctx
      .audit({
        orgId: channel.orgId,
        actor,
        action: next ? 'task.channel_board.set' : 'task.channel_board.cleared',
        target: `channel:${channelId}`,
        data: { boardId: next?.boardId ?? null, projectId: next?.projectId ?? null, previousBoardId: previous?.boardId ?? null },
      })
      .catch(() => {});
    return next;
  }

  /**
   * PLQ-485 (D42): the default board and columns of a new project, named in its creator's language.
   * PLQ-490: registered synchronously when `project.created` is handled (before the creating
   * request has answered), so a first access to the project's boards waits for it instead of
   * racing it with an English board.
   */
  function seedProject(projectId: Id, createdBy: Id | null): Promise<void> {
    const running = seedingProjects.get(projectId);
    if (running) return running;
    const seeding = seedProjectNow(projectId, createdBy).finally(() => seedingProjects.delete(projectId));
    seedingProjects.set(projectId, seeding);
    return seeding;
  }

  async function seedProjectNow(projectId: Id, createdBy: Id | null): Promise<void> {
    const project = await ctx.identity.getProject(projectId);
    if (!project) return;
    const locale = await ctx.identity.localeOf(createdBy);
    await db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`task_boards:${project.id}`}))`;
      const boards = await ensureBoards(tx, project, locale);
      const board = boards.find((b) => b.isDefault) ?? boards[0];
      if (board) await ensureColumns(tx, board, locale);
    });
  }

  /** A channel moved to another project: its default board of the old project no longer applies. */
  async function onChannelUpdated(channel: Pick<Channel, 'id' | 'orgId' | 'projectId'>): Promise<void> {
    if (!channel.projectId) return;
    const current = await getChannelBoard(channel.id);
    if (!current || current.projectId === channel.projectId) return;
    await db`DELETE FROM task_channel_boards WHERE channel_id = ${channel.id} AND board_id = ${current.boardId}`;
    await bus.emit('task.channel_board.updated', { orgId: channel.orgId, channelId: channel.id, board: null }, { audience: { channel: channel.id } });
    await ctx
      .audit({
        orgId: channel.orgId,
        actor: { kind: 'system' },
        action: 'task.channel_board.cleared',
        target: `channel:${channel.id}`,
        data: { boardId: null, previousBoardId: current.boardId, reason: 'channel_project_changed' },
      })
      .catch(() => {});
  }

  /** PLQ-453 (D36): a repository must be one of the task's project's repositories. */
  async function validateRepo(projectId: Id, repoId: Id | null | undefined): Promise<{ name: string } | null> {
    if (!repoId) return null;
    const repo = await ctx.identity.getProjectRepo(repoId);
    if (!repo || repo.projectId !== projectId) throw badRequest(sm('repositoryDoesNotBelongTaskProject'));
    return repo;
  }

  /**
   * Default repositories of a board: deduplicated, every one a repository of the project. Ids the
   * board already had whose repository was deleted since are dropped instead of refused, so a
   * client echoing the stored list back can still edit it.
   */
  async function cleanBoardRepos(projectId: Id, ids: Id[], current: readonly Id[] = []): Promise<Id[]> {
    let unique = [...new Set(ids)];
    if (!unique.length) return [];
    const known = new Set((await ctx.identity.listProjectRepos(projectId)).map((r) => r.id));
    const stale = new Set(current.filter((id) => !known.has(id)));
    unique = unique.filter((id) => !stale.has(id));
    if (unique.some((id) => !known.has(id))) throw badRequest(sm('repositoryDoesNotBelongBoardProject'));
    if (unique.length > MAX_BOARD_REPOS) throw badRequest(sm('boardMostDefaultRepositories', { MAX_BOARD_REPOS }));
    return unique;
  }

  /** Validate an assignee belongs to the org (users: member; agents: same org when the agents service is up). */

  async function validateAssignee(orgId: Id, assignee: Actor | null | undefined): Promise<void> {
    if (!assignee) return;
    if (assignee.kind === 'system') throw badRequest(sm('taskAssignedOnlyPersonAgent'));
    if (assignee.kind === 'user') {
      const role = await ctx.identity.getOrgRole(assignee.id, orgId);
      if (!role) throw badRequest(sm('personNotMemberOrganization'));
      return;
    }
    const agents = ctx.services.optional('agents');
    if (!agents) return; // agents module not loaded: accept, cannot verify
    const agent = await agents.getAgent(assignee.id);
    if (!agent || agent.orgId !== orgId) throw badRequest(sm('agentNotFoundOrganization'));
  }

  async function appendPosition(q: Queryable, boardId: Id, status: string): Promise<number> {
    const [row] = await q<{ max: number | null }[]>`SELECT max(position) AS max FROM tasks WHERE board_id = ${boardId} AND status = ${status}`;
    return (row?.max ?? 0) + POSITION_STEP;
  }

  async function recordActivity(task: Pick<Task, 'id' | 'orgId' | 'projectId' | 'boardId'>, actor: Actor, kind: TaskActivityKind, data: JsonObject = {}, q: Queryable = db): Promise<TaskActivity> {
    const a = actorCols(actor);
    const [row] = await q<ActivityRow[]>`
      INSERT INTO task_activity (org_id, task_id, actor_kind, actor_id, kind, data)
      VALUES (${task.orgId}, ${task.id}, ${a.kind}, ${a.id}, ${kind}, ${q.json(data as never)})
      RETURNING id, task_id, actor_kind, actor_id, kind, data, created_at`;
    const activity = rowToActivity(row!);
    // emitted after the caller's transaction would be ideal; activity is append-only so emitting now is safe enough
    await bus.emit('task.activity.created', { taskId: task.id, projectId: task.projectId, boardId: task.boardId, activity }, audience(task.projectId));
    return activity;
  }

  async function taskKey(task: Pick<Task, 'projectId' | 'number'>): Promise<string> {
    const project = await ctx.identity.getProject(task.projectId);
    return `${taskKeyPrefix(project?.slug ?? 'task')}-${task.number}`;
  }

  // -------------------------------------------------------------------------------------------
  // create
  // -------------------------------------------------------------------------------------------

  /** open = its column is not a done column */
  async function findByDedupeKey(q: Queryable, orgId: Id, key: string, openOnly: boolean): Promise<Task | null> {
    const rows = await q.unsafe<TaskRow[]>(
      `SELECT ${TASK_COLS} FROM tasks
       WHERE org_id = $1 AND dedupe_key = $2
         ${openOnly ? 'AND NOT EXISTS (SELECT 1 FROM task_columns c WHERE c.board_id = tasks.board_id AND c.key = tasks.status AND c.is_done)' : ''}
       ORDER BY created_at DESC LIMIT 1`,
      [orgId, key],
    );
    return rows[0] ? rowToTask(rows[0]) : null;
  }

  async function findTaskByDedupeKey(orgId: Id, key: string, opts: { openOnly?: boolean } = {}): Promise<Task | null> {
    return findByDedupeKey(db, orgId, key.trim().slice(0, 500), opts.openOnly ?? false);
  }

  async function createTask(input: CreateTaskInput, actor: Actor, options: CreateOptions = {}): Promise<Task> {
    return (await createTaskImpl(input, actor, options, false)).task;
  }

  async function createTaskDeduped(input: CreateTaskInput & { dedupeKey: string }, actor: Actor, options: CreateOptions = {}): Promise<{ task: Task; reused: boolean }> {
    if (!input.dedupeKey?.trim()) throw badRequest(sm('missingDedupeKey'));
    return createTaskImpl(input, actor, options, true);
  }

  async function createTaskImpl(input: CreateTaskInput, actor: Actor, options: CreateOptions, dedupe: boolean): Promise<{ task: Task; reused: boolean }> {
    const title = input.title?.trim();
    if (!title) throw badRequest(sm('taskTitleRequired'));
    const project = await requireProject(input.projectId, input.orgId);
    if (project.archivedAt) throw badRequest(sm('projectArchived'));
    const priority = input.priority ?? 'none';
    if (!PRIORITIES.has(priority)) throw badRequest(sm('invalidPriority'));
    await validateAssignee(project.orgId, input.assignee);
    await validateRepo(project.id, input.repoId);

    const dedupeKey = input.dedupeKey?.trim().slice(0, 500) || null;
    let reused: Task | null = null;
    // PLQ-459 (D36): no board chosen → the default board of the channel the task comes from
    const boardId = input.boardId ?? (await channelBoardFor(project.id, input.channelId));
    const task = await db.begin(async (tx) => {
      const board = await resolveBoard(tx, project, boardId);
      const columns = await ensureColumns(tx, board);
      if (dedupe && dedupeKey) {
        // serialize creators of the same key (concurrent webhook + poll, crash re-runs)
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`task-dedupe:${project.orgId}:${dedupeKey}`}, 0))`;
        reused = await findByDedupeKey(tx, project.orgId, dedupeKey, true);
        if (reused) return reused;
      }
      let status = columns[0]!.key;
      if (input.status) {
        if (!columns.some((c) => c.key === input.status)) throw badRequest(sm('unknownColumn', { status: input.status }));
        status = input.status;
      }
      const [counter] = await tx<{ lastNumber: number }[]>`
        INSERT INTO task_counters (project_id, last_number) VALUES (${project.id}, 1)
        ON CONFLICT (project_id) DO UPDATE SET last_number = task_counters.last_number + 1
        RETURNING last_number`;
      const position = options.position ?? (await appendPosition(tx, board.id, status));
      const createdBy = actorCols(actor);
      const assignee = input.assignee ?? null;
      const source = input.source ?? { kind: 'hive' as const };
      const rows = await tx.unsafe<TaskRow[]>(
        `INSERT INTO tasks (org_id, project_id, number, title, description, status, priority, assignee_kind, assignee_id, labels,
           source_kind, source_external_id, source_url, context, links, position, created_by_kind, created_by_id, due_at, board_id, repo_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[], $11, $12, $13, $14::jsonb, $15::jsonb, $16, $17, $18, $19, $20, $21::uuid)
         RETURNING ${TASK_COLS}`,
        [
          project.orgId,
          project.id,
          counter!.lastNumber,
          title.slice(0, 500),
          input.description ?? '',
          status,
          priority,
          assignee && assignee.kind !== 'system' ? assignee.kind : null,
          assignee && assignee.kind !== 'system' ? assignee.id : null,
          cleanLabels(input.labels ?? []),
          source.kind,
          source.externalId ?? null,
          source.url ?? null,
          input.context ?? {},
          input.links ?? [],
          position,
          createdBy.kind,
          createdBy.id,
          input.dueAt ?? null,
          board.id,
          input.repoId ?? null,
        ] as never[],
      );
      if (dedupeKey) await tx`UPDATE tasks SET dedupe_key = ${dedupeKey} WHERE id = ${rows[0]!.id}`;
      const created = rowToTask(rows[0]!);
      await recordActivity(created, actor, 'created', { source: source.kind, ...(options.origin === 'linear' ? { origin: 'linear' } : {}) }, tx);
      return created;
    });
    if (reused) return { task: reused, reused: true };

    await bus.emit('task.created', { task }, audience(task.projectId));
    await ctx.audit({ orgId: task.orgId, actor, action: 'task.created', target: `task:${task.id}`, data: { projectId: task.projectId, boardId: task.boardId, number: task.number } }).catch(() => {});
    if (task.assignee?.kind === 'user' && !sameActor(task.assignee, actor)) {
      await notify([task.assignee.id], { title: sm('notify.taskAssigned'), body: `${await taskKey(task)}: ${task.title}`, link: `/tasks/${task.id}` });
    }

    if (input.startWorkflowId) {
      try {
        return { task: (await runWorkflow(task.id, input.startWorkflowId, actor, input.startWorkflowProvenance ? { provenance: input.startWorkflowProvenance } : {})).task, reused: false };
      } catch (err) {
        log.warn({ err, taskId: task.id }, 'tasks: could not start workflow for a new task');
        await recordActivity(task, actor, 'workflow_started', { workflowId: input.startWorkflowId, error: (err as Error).message });
      }
    }
    return { task, reused: false };
  }

  // -------------------------------------------------------------------------------------------
  // update
  // -------------------------------------------------------------------------------------------

  async function updateTask(taskId: Id, patch: UpdateTaskInput, actor: Actor, options: UpdateOptions = {}): Promise<Task> {
    const origin = options.origin ?? 'hive';
    const result = await db.begin(async (tx) => {
      const row = await loadRow(tx, taskId, true);
      if (!row) throw notFound(sm('taskNotFound'));
      const previous = rowToTask(row);
      const sets: Record<string, unknown> = {};
      const changes: (keyof Task)[] = [];
      const activities: { kind: TaskActivityKind; data: JsonObject }[] = [];
      const edited: string[] = [];

      if (patch.title !== undefined) {
        const title = patch.title.trim();
        if (!title) throw badRequest(sm('taskTitleRequired'));
        if (title !== previous.title) {
          sets['title'] = title.slice(0, 500);
          changes.push('title');
          edited.push('title');
        }
      }
      if (patch.description !== undefined && patch.description !== previous.description) {
        sets['description'] = patch.description;
        changes.push('description');
        edited.push('description');
      }
      // D36: another board of the same project; the task keeps its number, its status maps to the
      // target board's column with the same key, else to its first column
      let boardId = previous.boardId;
      let fromColumns: TaskColumn[] | null = null;
      if (patch.boardId !== undefined && patch.boardId !== previous.boardId) {
        const project = { id: previous.projectId, orgId: previous.orgId };
        const fromBoard = await resolveBoard(tx, project, previous.boardId);
        const toBoard = await resolveBoard(tx, project, patch.boardId);
        fromColumns = await ensureColumns(tx, fromBoard);
        boardId = toBoard.id;
        sets['board_id'] = toBoard.id;
        changes.push('boardId');
        activities.push({ kind: 'board_changed', data: { from: fromBoard.id, to: toBoard.id, fromName: fromBoard.name, toName: toBoard.name } });
      }
      const boardChanged = boardId !== previous.boardId;
      if ((patch.status !== undefined && patch.status !== previous.status) || boardChanged) {
        const columns = await ensureColumns(tx, { id: boardId, orgId: previous.orgId, projectId: previous.projectId });
        const status =
          patch.status ??
          statusOnBoard(
            previous.status,
            columns.map((c) => c.key),
          );
        const to = columns.find((c) => c.key === status);
        if (!to) throw badRequest(sm('unknownColumn', { status }));
        if (status !== previous.status) {
          sets['status'] = status;
          changes.push('status');
          const from = (fromColumns ?? columns).find((c) => c.key === previous.status);
          activities.push({ kind: 'status_changed', data: { from: previous.status, to: status, fromName: from?.name ?? previous.status, toName: to.name } });
        }
        if (patch.position === undefined && (status !== previous.status || boardChanged)) sets['position'] = await appendPosition(tx, boardId, status);
      }
      if (patch.repoId !== undefined && (patch.repoId ?? null) !== previous.repoId) {
        const to = await validateRepo(previous.projectId, patch.repoId);
        const from = previous.repoId ? await ctx.identity.getProjectRepo(previous.repoId).catch(() => null) : null;
        sets['repo_id'] = patch.repoId ?? null;
        changes.push('repoId');
        activities.push({ kind: 'repo_changed', data: { from: previous.repoId, to: patch.repoId ?? null, fromName: from?.name ?? null, toName: to?.name ?? null } });
      }
      if (patch.priority !== undefined && patch.priority !== previous.priority) {
        if (!PRIORITIES.has(patch.priority)) throw badRequest(sm('invalidPriority'));
        sets['priority'] = patch.priority;
        changes.push('priority');
        activities.push({ kind: 'priority_changed', data: { from: previous.priority, to: patch.priority } });
      }
      if (patch.assignee !== undefined && !sameActor(patch.assignee, previous.assignee)) {
        await validateAssignee(previous.orgId, patch.assignee);
        const a = patch.assignee;
        sets['assignee_kind'] = a && a.kind !== 'system' ? a.kind : null;
        sets['assignee_id'] = a && a.kind !== 'system' ? a.id : null;
        changes.push('assignee');
        activities.push({ kind: 'assigned', data: { from: (previous.assignee as JsonObject | null) ?? null, to: (a as JsonObject | null) ?? null } });
      }
      if (patch.labels !== undefined) {
        const labels = cleanLabels(patch.labels);
        if (!sameLabels(labels, previous.labels)) {
          sets['labels'] = labels;
          changes.push('labels');
          const lower = (xs: string[]) => new Set(xs.map((x) => x.toLowerCase()));
          const before = lower(previous.labels);
          const after = lower(labels);
          activities.push({
            kind: 'labels_changed',
            data: { added: labels.filter((l) => !before.has(l.toLowerCase())), removed: previous.labels.filter((l) => !after.has(l.toLowerCase())) },
          });
        }
      }
      if (patch.links !== undefined && JSON.stringify(patch.links) !== JSON.stringify(previous.links)) {
        sets['links'] = patch.links;
        changes.push('links');
        edited.push('links');
      }
      if (patch.context !== undefined && JSON.stringify(patch.context) !== JSON.stringify(previous.context)) {
        sets['context'] = patch.context;
        changes.push('context');
      }
      if (patch.dueAt !== undefined && (patch.dueAt ? new Date(patch.dueAt).toISOString() : null) !== previous.dueAt) {
        sets['due_at'] = patch.dueAt;
        changes.push('dueAt');
        edited.push('dueAt');
      }
      if (patch.position !== undefined && patch.position !== previous.position) {
        if (!Number.isFinite(patch.position)) throw badRequest(sm('invalidPosition'));
        sets['position'] = patch.position;
        changes.push('position');
      }

      if (Object.keys(sets).length === 0) return { task: previous, previous, changes };

      const keys = Object.keys(sets);
      const casts: Record<string, string> = { links: '::jsonb', context: '::jsonb', labels: '::text[]', due_at: '::timestamptz', assignee_id: '::uuid', board_id: '::uuid', repo_id: '::uuid' };
      const assignments = keys.map((k, i) => `${k} = $${i + 2}${casts[k] ?? ''}`).join(', ');
      const rows = await tx.unsafe<TaskRow[]>(`UPDATE tasks SET ${assignments} WHERE id = $1 RETURNING ${TASK_COLS}`, [taskId, ...keys.map((k) => sets[k])] as never[]);
      const task = rowToTask(rows[0]!);
      if (!options.silent) {
        if (edited.length) activities.unshift({ kind: 'updated', data: { fields: edited } });
        for (const a of activities) await recordActivity(task, actor, a.kind, origin === 'linear' ? { ...a.data, origin: 'linear' } : a.data, tx);
      }
      return { task, previous, changes };
    });

    const { task, previous, changes } = result;
    if (changes.length === 0) return task;
    await bus.emit('task.updated', { task, changes }, audience(task.projectId));

    if (changes.includes('assignee') && task.assignee?.kind === 'user' && !sameActor(task.assignee, actor)) {
      await notify([task.assignee.id], { title: sm('notify.taskAssigned'), body: `${await taskKey(task)}: ${task.title}`, link: `/tasks/${task.id}` });
    }
    for (const hook of hooks) background('afterUpdate hook', () => hook({ task, previous, changes, actor, origin }));
    return task;
  }

  async function moveTask(taskId: Id, input: MoveTaskInput, actor: Actor): Promise<Task> {
    const position = await db.begin(async (tx) => {
      const row = await loadRow(tx, taskId, true);
      if (!row) throw notFound(sm('taskNotFound'));
      const columns = await ensureColumns(tx, { id: row.boardId, orgId: row.orgId, projectId: row.projectId });
      if (!columns.some((c) => c.key === input.status)) throw badRequest(sm('unknownColumn', { status: input.status }));
      const others = await tx<{ id: Id; position: number }[]>`
        SELECT id, position FROM tasks WHERE board_id = ${row.boardId} AND status = ${input.status} AND id <> ${taskId}
        ORDER BY position, number FOR UPDATE`;
      const index = input.index ?? others.length;
      let pos = positionAt(
        others.map((o) => Number(o.position)),
        index,
      );
      if (pos === null) {
        const fresh = renumbered(others.length);
        for (const [i, o] of others.entries()) await tx`UPDATE tasks SET position = ${fresh[i]!} WHERE id = ${o.id}`;
        pos = positionAt(fresh, index)!;
      }
      return pos;
    });
    return updateTask(taskId, { status: input.status, position }, actor);
  }

  async function deleteTask(taskId: Id, actor: Actor): Promise<void> {
    const row = await loadRow(db, taskId);
    if (!row) throw notFound(sm('taskNotFound'));
    await db.begin(async (tx) => {
      if (row.sourceExternalId && row.sourceKind !== 'hive') {
        await tx`
          INSERT INTO task_source_tombstones (org_id, source_kind, external_id) VALUES (${row.orgId}, ${row.sourceKind}, ${row.sourceExternalId})
          ON CONFLICT DO NOTHING`;
      }
      await tx`DELETE FROM tasks WHERE id = ${taskId}`;
    });
    await bus.emit('task.deleted', { taskId, projectId: row.projectId, boardId: row.boardId, orgId: row.orgId }, audience(row.projectId));
    await ctx.audit({ orgId: row.orgId, actor, action: 'task.deleted', target: `task:${taskId}`, data: { title: row.title, number: row.number } }).catch(() => {});
  }

  // -------------------------------------------------------------------------------------------
  // queries
  // -------------------------------------------------------------------------------------------

  async function getTask(taskId: Id): Promise<Task | null> {
    const row = await loadRow(db, taskId);
    return row ? rowToTask(row) : null;
  }

  async function listTasks(filter: TaskFilter): Promise<Task[]> {
    if (!filter.projectId && !filter.orgId) throw new Error('listTasks: projectId or orgId is required');
    const where: string[] = [];
    const params: unknown[] = [];
    const p = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    if (filter.projectId) where.push(`project_id = ${p(filter.projectId)}`);
    if (filter.orgId) where.push(`org_id = ${p(filter.orgId)}`);
    if (filter.boardId) where.push(`board_id = ${p(filter.boardId)}`);
    if (filter.status?.length) where.push(`status = ANY(${p(filter.status)}::text[])`);
    if (filter.priority?.length) where.push(`priority = ANY(${p(filter.priority)}::text[])`);
    if (filter.source?.length) where.push(`source_kind = ANY(${p(filter.source)}::text[])`);
    if (filter.labels?.length) where.push(`labels && ${p(filter.labels)}::text[]`);
    if (filter.assignee?.length) {
      const ors: string[] = [];
      for (const a of filter.assignee) {
        if (a === 'none') ors.push('assignee_id IS NULL');
        else {
          const [kind, id] = a.split(':');
          if ((kind === 'user' || kind === 'agent') && id && /^[0-9a-f-]{36}$/i.test(id)) ors.push(`(assignee_kind = ${p(kind)} AND assignee_id = ${p(id)}::uuid)`);
        }
      }
      if (ors.length) where.push(`(${ors.join(' OR ')})`);
    }
    let order = 'status, position, number';
    if (filter.q?.trim()) {
      const q = filter.q.trim();
      const asNumber = /^(?:[a-z0-9]+-)?(\d{1,9})$/i.exec(q);
      const qp = p(q);
      where.push(`(search @@ websearch_to_tsquery('hive', ${qp}) OR hive_unaccent(title) ILIKE '%' || hive_unaccent(${qp}) || '%'${asNumber ? ` OR number = ${p(Number(asNumber[1]))}` : ''})`);
      order = `ts_rank(search, websearch_to_tsquery('hive', ${qp})) DESC, updated_at DESC`;
    }
    const limit = Math.min(Math.max(filter.limit ?? 1000, 1), 5000);
    const rows = await db.unsafe<TaskRow[]>(`SELECT ${TASK_COLS} FROM tasks WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${limit}`, params as never[]);
    return rows.map(rowToTask);
  }

  async function findBySource(orgId: Id, kind: Task['source']['kind'], externalId: string): Promise<Task | null> {
    const rows = await db.unsafe<TaskRow[]>(`SELECT ${TASK_COLS} FROM tasks WHERE org_id = $1 AND source_kind = $2 AND source_external_id = $3`, [orgId, kind, externalId]);
    return rows[0] ? rowToTask(rows[0]) : null;
  }

  async function isTombstoned(orgId: Id, kind: Task['source']['kind'], externalId: string): Promise<boolean> {
    const [row] = await db`SELECT 1 AS x FROM task_source_tombstones WHERE org_id = ${orgId} AND source_kind = ${kind} AND external_id = ${externalId}`;
    return !!row;
  }

  // -------------------------------------------------------------------------------------------
  // columns
  // -------------------------------------------------------------------------------------------

  async function setColumns(
    projectId: Id,
    input: { key?: string | null; name: string; color?: string | null; isDone?: boolean }[],
    actor: Actor,
    options: { moveTo?: string; boardId?: Id } = {},
  ): Promise<TaskColumn[]> {
    const project = await requireProject(projectId);
    const board = await resolveBoard(db, project, options.boardId);
    let specs;
    try {
      specs = normalizeColumns(input);
    } catch (err) {
      throw badRequest((err as Error).message);
    }
    const columns = await db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`task_columns:${board.id}`}))`;
      const existing = await ensureColumns(tx, board);
      const keys = new Set(specs.map((s) => s.key));
      const removed = existing.filter((c) => !keys.has(c.key));
      if (removed.length) {
        const target = options.moveTo ?? specs[0]!.key;
        if (!keys.has(target)) throw badRequest(sm('unknownTargetColumn', { target }));
        let next = await appendPosition(tx, board.id, target);
        const moving = await tx<{ id: Id }[]>`
          SELECT id FROM tasks WHERE board_id = ${board.id} AND status = ANY(${removed.map((r) => r.key)}::text[]) ORDER BY status, position`;
        for (const m of moving) {
          await tx`UPDATE tasks SET status = ${target}, position = ${next} WHERE id = ${m.id}`;
          next += POSITION_STEP;
        }
        await tx`DELETE FROM task_columns WHERE board_id = ${board.id} AND key = ANY(${removed.map((r) => r.key)}::text[])`;
      }
      for (const [i, s] of specs.entries()) {
        await tx`
          INSERT INTO task_columns (org_id, project_id, board_id, key, name, color, position, is_done)
          VALUES (${project.orgId}, ${projectId}, ${board.id}, ${s.key}, ${s.name}, ${s.color}, ${i}, ${s.isDone})
          ON CONFLICT (board_id, key) DO UPDATE SET name = EXCLUDED.name, color = EXCLUDED.color, position = EXCLUDED.position, is_done = EXCLUDED.is_done`;
      }
      return ensureColumns(tx, board);
    });
    await bus.emit('task.columns.updated', { projectId, boardId: board.id, columns }, audience(projectId));
    await ctx.audit({ orgId: project.orgId, actor, action: 'task.columns.updated', target: `project:${projectId}`, data: { boardId: board.id, columns: columns.map((c) => c.key) } }).catch(() => {});
    return columns;
  }

  // -------------------------------------------------------------------------------------------
  // boards (D36)
  // -------------------------------------------------------------------------------------------

  async function emitBoards(project: Pick<Project, 'id' | 'orgId'>): Promise<TaskBoard[]> {
    const boards = await selectBoards(db, project.id);
    await bus.emit('task.boards.updated', { orgId: project.orgId, projectId: project.id, boards }, audience(project.id));
    return boards;
  }

  function cleanBoardInput(input: BoardInput): { name?: string; slug?: string; description?: string; team?: string | null; linear_team?: string | null } {
    const out: { name?: string; slug?: string; description?: string; team?: string | null; linear_team?: string | null } = {};
    if (input.name !== undefined) {
      const name = input.name.trim().slice(0, 80);
      if (!name) throw badRequest(sm('boardNameCannotEmpty'));
      out.name = name;
    }
    if (input.slug !== undefined) {
      const slug = input.slug.trim().toLowerCase();
      if (!BOARD_SLUG_RE.test(slug)) throw badRequest(sm('invalidBoardIdentifierLowercaseLettersDigits'));
      out.slug = slug;
    }
    if (input.description !== undefined) out.description = input.description.trim().slice(0, 2000);
    if (input.team !== undefined) out.team = input.team?.trim().slice(0, 80) || null;
    if (input.linearTeam !== undefined) {
      const team = input.linearTeam?.trim() || null;
      if (team && !LINEAR_TEAM_RE.test(team)) throw badRequest(sm('invalidLinearTeamKeyEG'));
      out.linear_team = team;
    }
    return out;
  }

  /** a unique violation on (project_id, slug) becomes a readable 409 */
  function slugConflict(err: unknown): never {
    const e = err as { code?: string; constraint_name?: string };
    if (e.code === '23505' && e.constraint_name === 'task_boards_linear_team') throw new HttpError(409, 'conflict', sm('linearTeamAlreadyAssignedAnotherBoard'));
    if (e.code === '23505') throw new HttpError(409, 'conflict', sm('boardIdentifierAlreadyExistsProject'));
    throw err;
  }

  async function createBoard(projectId: Id, input: BoardInput & { name: string; copyColumnsFrom?: Id | null }, actor: Actor): Promise<TaskBoard> {
    const project = await requireProject(projectId);
    if (project.archivedAt) throw badRequest(sm('projectArchived'));
    const clean = cleanBoardInput(input);
    const defaultRepoIds = input.defaultRepoIds ? await cleanBoardRepos(project.id, input.defaultRepoIds) : [];
    const board = await db
      .begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${`task_boards:${project.id}`}))`;
        const boards = await ensureBoards(tx, project);
        if (boards.length >= MAX_BOARDS) throw badRequest(sm('mostBoardsProject', { MAX_BOARDS }));
        const slug =
          clean.slug ??
          boardSlugFromName(
            clean.name!,
            boards.map((b) => b.slug),
          );
        const position = Math.max(-1, ...boards.map((b) => b.position)) + 1;
        const rows = await tx.unsafe<BoardRow[]>(
          `INSERT INTO task_boards (org_id, project_id, name, slug, description, team, position, is_default, default_repo_ids, linear_team)
           VALUES ($1, $2, $3, $4, $5, $6, $7, false, $8::uuid[], $9) RETURNING ${BOARD_COLS}`,
          [project.orgId, project.id, clean.name!, slug, clean.description ?? '', clean.team ?? null, position, defaultRepoIds, clean.linear_team ?? null] as never[],
        );
        const created = rowToBoard(rows[0]!);
        // PLQ-485 (D42): a new board's columns are named in its creator's language
        let specs: { key: string; name: string; color: string | null; isDone: boolean }[] = defaultColumns(actor.kind === 'user' ? await ctx.identity.localeOf(actor.id) : 'en');
        if (input.copyColumnsFrom) {
          const source = boards.find((b) => b.id === input.copyColumnsFrom);
          if (!source) throw badRequest(sm('boardCopyColumnsNotFound'));
          specs = (await ensureColumns(tx, source)).map((c) => ({ key: c.key, name: c.name, color: c.color, isDone: c.isDone }));
        }
        await insertColumns(tx, created, specs);
        return created;
      })
      .catch(slugConflict);
    await emitBoards(project);
    await ctx.audit({ orgId: project.orgId, actor, action: 'task.board.created', target: `task_board:${board.id}`, data: { projectId, name: board.name, slug: board.slug } }).catch(() => {});
    return board;
  }

  async function updateBoard(boardId: Id, patch: BoardInput & { isDefault?: true }, actor: Actor): Promise<TaskBoard> {
    const current = await getBoard(boardId);
    if (!current) throw notFound(sm('boardNotFound'));
    const clean: Record<string, unknown> = cleanBoardInput(patch);
    if (patch.defaultRepoIds !== undefined) {
      const ids = await cleanBoardRepos(current.projectId, patch.defaultRepoIds, current.defaultRepoIds);
      if (ids.length !== current.defaultRepoIds.length || ids.some((id, i) => id !== current.defaultRepoIds[i])) clean['default_repo_ids'] = ids;
    }
    const board = await db
      .begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${`task_boards:${current.projectId}`}))`;
        if (patch.isDefault && !current.isDefault) {
          await tx`UPDATE task_boards SET is_default = false WHERE project_id = ${current.projectId} AND is_default`;
          await tx`UPDATE task_boards SET is_default = true WHERE id = ${boardId}`;
        }
        const before = new Map<string, unknown>(Object.entries(current));
        const sets: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(clean)) if (v !== before.get(k)) sets[k] = v;
        if (Object.keys(sets).length) {
          const keys = Object.keys(sets);
          await tx.unsafe(`UPDATE task_boards SET ${keys.map((k, i) => `${k} = $${i + 2}${k === 'default_repo_ids' ? '::uuid[]' : ''}`).join(', ')} WHERE id = $1`, [
            boardId,
            ...keys.map((k) => sets[k]),
          ] as never[]);
        }
        const rows = await tx.unsafe<BoardRow[]>(`SELECT ${BOARD_COLS} FROM task_boards WHERE id = $1`, [boardId]);
        return rowToBoard(rows[0]!);
      })
      .catch(slugConflict);
    await emitBoards({ id: board.projectId, orgId: board.orgId });
    await ctx
      .audit({
        orgId: board.orgId,
        actor,
        action: 'task.board.updated',
        target: `task_board:${board.id}`,
        data: { projectId: board.projectId, fields: [...Object.keys(clean), ...(patch.isDefault ? ['isDefault'] : [])] },
      })
      .catch(() => {});
    return board;
  }

  async function reorderBoards(projectId: Id, boardIds: Id[], actor: Actor): Promise<TaskBoard[]> {
    const project = await requireProject(projectId);
    await db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`task_boards:${project.id}`}))`;
      const boards = await ensureBoards(tx, project);
      const known = new Set(boards.map((b) => b.id));
      if (boardIds.length !== boards.length || new Set(boardIds).size !== boardIds.length || boardIds.some((id) => !known.has(id))) {
        throw badRequest(sm('orderMustContainEveryBoardProject'));
      }
      for (const [i, id] of boardIds.entries()) await tx`UPDATE task_boards SET position = ${i} WHERE id = ${id} AND position <> ${i}`;
    });
    const boards = await emitBoards(project);
    await ctx.audit({ orgId: project.orgId, actor, action: 'task.board.reordered', target: `project:${projectId}`, data: { boards: boardIds } }).catch(() => {});
    return boards;
  }

  async function deleteBoard(boardId: Id, options: { moveTo?: Id }, actor: Actor): Promise<{ moved: number; to: TaskBoard }> {
    const current = await getBoard(boardId);
    if (!current) throw notFound(sm('boardNotFound'));
    const project = { id: current.projectId, orgId: current.orgId };
    const outcome = await db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`task_boards:${project.id}`}))`;
      const boards = await ensureBoards(tx, project);
      const others = boards.filter((b) => b.id !== boardId);
      if (others.length === 0) throw badRequest(sm('projectMustLeastOneBoard'));
      let target: TaskBoard;
      if (options.moveTo) {
        const found = others.find((b) => b.id === options.moveTo);
        if (!found) throw badRequest(sm('unknownTargetBoard'));
        target = found;
      } else {
        target = others.find((b) => b.isDefault) ?? others[0]!;
      }
      const targetKeys = (await ensureColumns(tx, target)).map((c) => c.key);
      const moving = await tx<{ id: Id; status: string }[]>`
        SELECT id, status FROM tasks WHERE board_id = ${boardId} ORDER BY status, position, number FOR UPDATE`;
      const next = new Map<string, number>();
      for (const m of moving) {
        const status = statusOnBoard(m.status, targetKeys);
        const position = next.get(status) ?? (await appendPosition(tx, target.id, status));
        next.set(status, position + POSITION_STEP);
        await tx`UPDATE tasks SET board_id = ${target.id}, status = ${status}, position = ${position} WHERE id = ${m.id}`;
      }
      await tx`DELETE FROM task_boards WHERE id = ${boardId}`;
      if (current.isDefault) await tx`UPDATE task_boards SET is_default = true WHERE id = ${target.id}`;
      const [fresh] = await tx.unsafe<BoardRow[]>(`SELECT ${BOARD_COLS} FROM task_boards WHERE id = $1`, [target.id]);
      return { moved: moving.map((m) => m.id), to: rowToBoard(fresh!) };
    });
    for (const id of outcome.moved) {
      const task = await getTask(id);
      if (task) await bus.emit('task.updated', { task, changes: ['boardId', 'status', 'position'] }, audience(task.projectId));
    }
    await emitBoards(project);
    await ctx
      .audit({
        orgId: current.orgId,
        actor,
        action: 'task.board.deleted',
        target: `task_board:${boardId}`,
        data: { projectId: current.projectId, name: current.name, movedTo: outcome.to.id, moved: outcome.moved.length },
      })
      .catch(() => {});
    return { moved: outcome.moved.length, to: outcome.to };
  }

  // -------------------------------------------------------------------------------------------
  // comments & activity
  // -------------------------------------------------------------------------------------------

  async function addComment(taskId: Id, body: string, author: Actor, metadata: JsonObject = {}): Promise<TaskComment> {
    const text = body.trim();
    if (!text) throw badRequest(sm('commentCannotEmpty'));
    const task = await getTask(taskId);
    if (!task) throw notFound(sm('taskNotFound'));
    const a = actorCols(author);
    const [row] = await db<CommentRow[]>`
      INSERT INTO task_comments (org_id, task_id, author_kind, author_id, body, metadata)
      VALUES (${task.orgId}, ${taskId}, ${a.kind}, ${a.id}, ${text.slice(0, 50_000)}, ${db.json(metadata as never)})
      RETURNING id, task_id, author_kind, author_id, body, metadata, edited_at, created_at`;
    const comment = rowToComment(row!);
    await bus.emit('task.comment.created', { boardId: task.boardId, taskId, projectId: task.projectId, comment }, audience(task.projectId));
    if (task.assignee?.kind === 'user' && !sameActor(task.assignee, author)) {
      await notify([task.assignee.id], { title: sm('notify.taskComment', { task: await taskKey(task) }), body: text.slice(0, 200), link: `/tasks/${task.id}` });
    }
    return comment;
  }

  async function getComment(commentId: Id): Promise<TaskComment | null> {
    const [row] = await db<CommentRow[]>`SELECT id, task_id, author_kind, author_id, body, metadata, edited_at, created_at FROM task_comments WHERE id = ${commentId}`;
    return row ? rowToComment(row) : null;
  }

  async function updateComment(commentId: Id, body: string, actor: Actor): Promise<TaskComment> {
    const existing = await getComment(commentId);
    if (!existing) throw notFound(sm('commentNotFound'));
    if (!sameActor(existing.author, actor)) throw forbidden(sm('editOnlyOwnComments'));
    const text = body.trim();
    if (!text) throw badRequest(sm('commentCannotEmpty'));
    const [row] = await db<CommentRow[]>`
      UPDATE task_comments SET body = ${text.slice(0, 50_000)}, edited_at = now() WHERE id = ${commentId}
      RETURNING id, task_id, author_kind, author_id, body, metadata, edited_at, created_at`;
    const comment = rowToComment(row!);
    const task = await getTask(comment.taskId);
    if (task) await bus.emit('task.comment.updated', { boardId: task.boardId, taskId: task.id, projectId: task.projectId, comment }, audience(task.projectId));
    return comment;
  }

  async function deleteComment(commentId: Id, actor: Actor): Promise<void> {
    const existing = await getComment(commentId);
    if (!existing) throw notFound(sm('commentNotFound'));
    const task = await getTask(existing.taskId);
    let allowed = sameActor(existing.author, actor);
    if (!allowed && actor.kind === 'user' && task) {
      const role = await ctx.identity.getOrgRole(actor.id, task.orgId);
      allowed = role === 'admin' || role === 'owner';
    }
    if (!allowed) throw forbidden(sm('deleteOnlyOwnComments'));
    await db`DELETE FROM task_comments WHERE id = ${commentId}`;
    if (task) await bus.emit('task.comment.deleted', { boardId: task.boardId, taskId: task.id, projectId: task.projectId, commentId }, audience(task.projectId));
  }

  async function listComments(taskId: Id): Promise<TaskComment[]> {
    const rows = await db<CommentRow[]>`
      SELECT id, task_id, author_kind, author_id, body, metadata, edited_at, created_at FROM task_comments WHERE task_id = ${taskId} ORDER BY seq`;
    return rows.map(rowToComment);
  }

  async function listActivity(taskId: Id): Promise<TaskActivity[]> {
    const rows = await db<ActivityRow[]>`
      SELECT id, task_id, actor_kind, actor_id, kind, data, created_at FROM task_activity WHERE task_id = ${taskId} ORDER BY seq LIMIT 500`;
    return rows.map(rowToActivity);
  }

  // -------------------------------------------------------------------------------------------
  // conversation → task
  // -------------------------------------------------------------------------------------------

  async function createFromConversation(input: CreateFromConversationInput, actor: Actor): Promise<Task> {
    const chat = ctx.services.chat;
    const transcript = await chat.getThreadTranscript({ messageId: input.messageId, includeThread: input.includeThread ?? true });
    if (actor.kind === 'user') {
      // public channels are readable without joining
      const allowed = await chat.canRead(actor.id, transcript.channelId);
      if (!allowed) throw forbidden(sm('youHaveNoAccessConversation'));
    }
    const root = transcript.messages.find((m) => m.id === (transcript.threadId ?? input.messageId)) ?? transcript.messages[0];
    const firstLine =
      (root?.body ?? '')
        .split('\n')
        .map((l) => l.trim())
        .find(Boolean) ?? 'Task from a conversation';
    const title = input.title?.trim() || (firstLine.length > 120 ? `${firstLine.slice(0, 117)}…` : firstLine);
    const context: TaskContext = {
      conversation: { channelId: transcript.channelId, messageId: input.messageId, threadId: transcript.threadId, transcript: transcript.markdown },
    };
    const links: TaskLink[] = [{ kind: 'message', channelId: transcript.channelId, messageId: input.messageId }];
    return createTask(
      {
        orgId: input.orgId,
        projectId: input.projectId,
        ...(input.boardId ? { boardId: input.boardId } : {}),
        channelId: transcript.channelId,
        title,
        description: input.description ?? '',
        priority: input.priority ?? 'none',
        assignee: input.assignee ?? null,
        labels: input.labels ?? [],
        context,
        links,
        ...(input.startWorkflowId ? { startWorkflowId: input.startWorkflowId } : {}),
      },
      actor,
    );
  }

  // -------------------------------------------------------------------------------------------
  // agents
  // -------------------------------------------------------------------------------------------

  async function assignToAgent(taskId: Id, input: AssignAgentInput, actor: Actor): Promise<{ task: Task; runId: Id | null }> {
    const agents = ctx.services.agents;
    const current = await getTask(taskId);
    if (!current) throw notFound(sm('taskNotFound'));
    const agent = await agents.getAgent(input.agentId);
    if (!agent || agent.orgId !== current.orgId) throw badRequest(sm('agentNotFoundOrganization'));

    // PLQ-453 (D36): a repository chosen before the start becomes the task's repository
    let task = await updateTask(taskId, { assignee: { kind: 'agent', id: agent.id }, ...(input.repoId ? { repoId: input.repoId } : {}) }, actor);
    if (input.run === false) return { task, runId: null };

    const columns = await columnsOf(task.projectId, task.boardId);
    const prompt = buildAgentPrompt({
      task,
      key: await taskKey(task),
      columns,
      comments: await listComments(taskId),
      ...(input.instruction ? { instruction: input.instruction } : {}),
    });
    let handle;
    try {
      handle = await agents.runAgent(agent.id, {
        prompt,
        actingUserId: input.actingUserId,
        ...(input.runnerTarget ? { runnerTarget: input.runnerTarget } : {}),
        ...(input.waitForMe ? { waitForMe: true } : {}),
        context: {
          projectId: task.projectId,
          taskId: task.id,
          ...(input.repoId ? { repoId: input.repoId } : {}),
          ...(task.context.conversation ? { transcript: task.context.conversation.transcript, channelId: task.context.conversation.channelId } : {}),
        },
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw badRequest(sm('couldNotStartAgent', { error: (err as Error).message }));
    }

    const entry: TaskAgentRun = { runId: handle.runId, agentId: agent.id, agentName: agent.name, status: 'running', startedAt: new Date().toISOString(), finishedAt: null, startedBy: actor };
    const runs = [...((task.context['agentRuns'] as TaskAgentRun[] | undefined) ?? []), entry].slice(-20);
    const patch: UpdateTaskInput = { context: { ...task.context, agentRuns: runs } };
    const inProgress = columns.find((c) => c.key === 'in_progress');
    const startIdx = columns.findIndex((c) => c.key === task.status);
    const progressIdx = columns.findIndex((c) => c.key === 'in_progress');
    if (inProgress && startIdx >= 0 && startIdx < progressIdx) patch.status = 'in_progress';
    task = await updateTask(taskId, patch, actor);
    await recordActivity(task, actor, 'agent_run_started', { runId: handle.runId, agentId: agent.id, agentName: agent.name });

    background('agent run completion', async () => {
      const done: AgentRunResult = await handle.done;
      await finishAgentRun(done.runId, done);
    });
    return { task, runId: handle.runId };
  }

  async function finishAgentRun(runId: Id, result: { status: RunStatus; result: string | null; error: string | null }): Promise<void> {
    if (!TERMINAL_RUN.includes(result.status)) return;
    const outcome = await db.begin(async (tx) => {
      const [hit] = await tx<{ id: Id }[]>`
        SELECT id FROM tasks WHERE context @> ${tx.json({ agentRuns: [{ runId }] } as never)} LIMIT 1`;
      if (!hit) return null;
      const row = await loadRow(tx, hit.id, true);
      if (!row) return null;
      const task = rowToTask(row);
      const runs = ((task.context['agentRuns'] as TaskAgentRun[] | undefined) ?? []).map((r) => ({ ...r }));
      const run = runs.find((r) => r.runId === runId);
      if (!run || TERMINAL_RUN.includes(run.status)) return null; // already recorded
      run.status = result.status;
      run.finishedAt = new Date().toISOString();
      await tx`UPDATE tasks SET context = ${tx.json({ ...task.context, agentRuns: runs } as never)} WHERE id = ${task.id}`;
      return { task, run };
    });
    if (!outcome) return;
    const { task, run } = outcome;
    const agentActor: Actor = { kind: 'agent', id: run.agentId };
    await recordActivity(task, agentActor, 'agent_run_finished', {
      runId,
      agentId: run.agentId,
      agentName: run.agentName,
      status: result.status,
      ...(result.error ? { error: result.error.slice(0, 2000) } : {}),
    });
    if (result.status === 'succeeded' && result.result?.trim()) {
      await addComment(task.id, result.result, agentActor, { runId });
    }
    const fresh = await getTask(task.id);
    if (fresh) await bus.emit('task.updated', { task: fresh, changes: ['context'] }, audience(fresh.projectId));
    if (fresh && result.status === 'succeeded' && fresh.status === 'in_progress') {
      const columns = await columnsOf(fresh.projectId, fresh.boardId);
      if (columns.some((c) => c.key === 'in_review')) await moveTask(fresh.id, { status: 'in_review', index: 0 }, agentActor);
    }
    if (run.startedBy.kind === 'user') {
      const key = await taskKey(task);
      await notify([run.startedBy.id], {
        title: result.status === 'succeeded' ? sm('notify.agentFinishedTask', { agent: run.agentName, task: key }) : sm('notify.agentTaskFailed', { agent: run.agentName, task: key }),
        body: result.status === 'succeeded' ? task.title : (result.error ?? sm('notify.agentRunEndedWithError')),
        link: `/tasks/${task.id}`,
      });
    }
  }

  // -------------------------------------------------------------------------------------------
  // workflows
  // -------------------------------------------------------------------------------------------

  async function runWorkflow(taskId: Id, workflowId: Id, actor: Actor, opts: { provenance?: RunProvenance } = {}): Promise<{ task: Task; runId: Id }> {
    const workflows = ctx.services.workflows;
    const task = await getTask(taskId);
    if (!task) throw notFound(sm('taskNotFound'));
    const key = await taskKey(task);
    const run = await workflows.startRun({
      workflowId,
      orgId: task.orgId,
      projectId: task.projectId,
      taskId: task.id,
      startedBy: actor,
      ...(opts.provenance ? { provenance: opts.provenance } : {}),
      context: {
        taskKey: key,
        task: {
          id: task.id,
          key,
          number: task.number,
          title: task.title,
          description: task.description,
          status: task.status,
          priority: task.priority,
          labels: task.labels,
          sourceKind: task.source.kind,
          sourceUrl: task.source.url ?? null,
          externalId: task.source.externalId ?? null,
        },
        ...(task.context.conversation ? { transcript: task.context.conversation.transcript } : {}),
      },
    });
    const links: TaskLink[] = [...task.links.filter((l) => !(l.kind === 'workflow_run' && l.runId === run.id)), { kind: 'workflow_run', runId: run.id }];
    const updated = await updateTask(taskId, { links }, actor, { silent: true });
    await recordActivity(updated, actor, 'workflow_started', { runId: run.id, workflowId });
    return { task: updated, runId: run.id };
  }

  async function onWorkflowRunUpdated(run: WorkflowRun): Promise<void> {
    if (!run.taskId || !TERMINAL_WORKFLOW.includes(run.status)) return;
    const task = await getTask(run.taskId);
    if (!task) return;
    const recorded = await db.begin(async (tx) => {
      // serialize concurrent updates of the same run so the outcome is recorded once
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`task_workflow:${run.id}`}))`;
      const [seen] = await tx`
        SELECT 1 AS x FROM task_activity WHERE task_id = ${task.id} AND kind = 'workflow_finished' AND data @> ${tx.json({ runId: run.id } as never)} LIMIT 1`;
      if (seen) return false;
      await recordActivity(task, { kind: 'system' }, 'workflow_finished', { runId: run.id, workflowId: run.workflowId, status: run.status }, tx);
      return true;
    });
    if (!recorded) return;
    if (!task.links.some((l) => l.kind === 'workflow_run' && l.runId === run.id)) {
      await updateTask(task.id, { links: [...task.links, { kind: 'workflow_run', runId: run.id }] }, { kind: 'system' }, { silent: true, origin: 'internal' });
    }
  }

  return {
    createTask,
    updateTask,
    getTask,
    listTasks,
    deleteTask,
    moveTask,
    listColumns: columnsOf,
    listBoards,
    getBoard,
    getChannelBoard,
    setChannelBoard,
    onChannelUpdated,
    seedProject,
    createBoard,
    updateBoard,
    reorderBoards,
    deleteBoard,
    setColumns,
    addComment,
    getComment,
    updateComment,
    deleteComment,
    listComments,
    listActivity,
    createFromConversation,
    assignToAgent,
    runWorkflow,
    finishAgentRun,
    onWorkflowRunUpdated,
    recordActivity,
    taskKey,
    findBySource,
    createTaskDeduped,
    findTaskByDedupeKey,
    isTombstoned,
    onAfterUpdate(hook) {
      hooks.add(hook);
      return () => hooks.delete(hook);
    },
    async idle() {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
  };
}
