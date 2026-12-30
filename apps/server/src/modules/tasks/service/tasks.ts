import {
  isHttpUrl,
  type Actor,
  type CreateTaskInput,
  type Id,
  type JsonObject,
  type RunProvenance,
  type Task,
  type TaskLink,
  type TaskUpdateOrigin,
  type UpdateTaskInput,
  isUuid,
} from '@hive/contracts';
import type { Queryable } from '../../../sdk.ts';
import { badRequest, notFound, projectArchived, sm } from '../../../sdk.ts';
import { positionAt, renumbered, statusOnBoard } from '../board.ts';
import { actorCols, cleanLabels, contextToStore, rowToTask, sameActor, sameLabels, TASK_COLS, type TaskRow } from '../repo.ts';
import type { MoveTaskInput, TaskActivityKind, TaskColumn, TaskFilter } from '../types.ts';
import type { TaskActivityLog } from './activity.ts';
import type { TaskBoardStore } from './boards.ts';
import type { TasksDeps } from './deps.ts';
import { errorMessage } from '@hive/contracts';

function safeLinks(links: readonly TaskLink[]): TaskLink[] {
  return links.filter((l) => l.kind !== 'url' || isHttpUrl(l.url));
}

export interface UpdateOptions {
  origin?: TaskUpdateOrigin;
  silent?: boolean;
}

export interface CreateOptions {
  origin?: TaskUpdateOrigin;
  position?: number;
}

export type StartTaskWorkflow = (taskId: Id, workflowId: Id, actor: Actor, opts: { provenance?: RunProvenance }) => Promise<{ task: Task }>;

const externalOrigin = (origin: TaskUpdateOrigin | undefined): JsonObject => (origin && origin !== 'hive' && origin !== 'internal' ? { origin } : {});

interface TaskPatchPlan {
  sets: Record<string, unknown>;
  changes: (keyof Task)[];
  activities: { kind: TaskActivityKind; data: JsonObject }[];
}

const PRIORITIES = new Set(['none', 'low', 'medium', 'high', 'urgent']);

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

export type TaskValidation = ReturnType<typeof createTaskValidation>;

export function createTaskValidation(deps: Pick<TasksDeps, 'ctx'>) {
  const { ctx } = deps;

  async function validateRepo(projectId: Id, repoId: Id | null | undefined): Promise<{ name: string } | null> {
    if (!repoId) return null;
    const repo = await ctx.identity.getProjectRepo(repoId);
    if (!repo || repo.projectId !== projectId) throw badRequest(sm('repositoryDoesNotBelongTaskProject'));
    return repo;
  }

  async function validateAssignee(orgId: Id, assignee: Actor | null | undefined): Promise<void> {
    if (!assignee) return;
    if (assignee.kind === 'system') throw badRequest(sm('taskAssignedOnlyPersonAgent'));
    if (assignee.kind === 'user') {
      const role = await ctx.identity.getOrgRole(assignee.id, orgId);
      if (!role) throw badRequest(sm('personNotMemberOrganization'));
      return;
    }
    const agents = ctx.services.optional('agents');
    if (!agents) return;
    const agent = await agents.getAgent(assignee.id);
    if (!agent || agent.orgId !== orgId) throw badRequest(sm('agentNotFoundOrganization'));
  }

  return { validateRepo, validateAssignee };
}

export function createTaskQueries(deps: Pick<TasksDeps, 'db'>) {
  const { db } = deps;

  async function findTaskByDedupeKey(orgId: Id, key: string, opts: { openOnly?: boolean } = {}): Promise<Task | null> {
    return findByDedupeKey(db, orgId, key.trim().slice(0, 500), opts.openOnly ?? false);
  }

  async function listTasks(filter: TaskFilter): Promise<Task[]> {
    if (!filter.projectId && !filter.orgId) throw new Error('listTasks: projectId or orgId is required');
    const where: string[] = ['NOT source_hidden'];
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
          if ((kind === 'user' || kind === 'agent') && isUuid(id)) ors.push(`(assignee_kind = ${p(kind)} AND assignee_id = ${p(id)}::uuid)`);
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

  async function listBySource(projectId: Id, kind: Task['source']['kind']): Promise<Task[]> {
    const rows = await db.unsafe<TaskRow[]>(`SELECT ${TASK_COLS} FROM tasks WHERE project_id = $1 AND source_kind = $2`, [projectId, kind]);
    return rows.map(rowToTask);
  }

  async function setHidden(taskIds: readonly Id[], hidden: boolean): Promise<void> {
    if (taskIds.length === 0) return;
    await db`UPDATE tasks SET source_hidden = ${hidden} WHERE id = ANY(${[...taskIds]}::uuid[])`;
  }

  return { findTaskByDedupeKey, listTasks, findBySource, listBySource, setHidden, isTombstoned };
}

export interface TaskCreationParts {
  boards: Pick<TaskBoardStore, 'requireProject' | 'resolveBoard' | 'ensureColumns'>;
  validation: TaskValidation;
  activity: Pick<TaskActivityLog, 'recordActivity'>;
  startWorkflow: StartTaskWorkflow;
}

export type TaskCreation = ReturnType<typeof createTaskCreation>;

export function createTaskCreation(deps: TasksDeps, parts: TaskCreationParts) {
  const { ctx, db, bus, log, audience, notify, taskKey, appendPosition } = deps;
  const { requireProject, resolveBoard, ensureColumns } = parts.boards;
  const { validateRepo, validateAssignee } = parts.validation;
  const { recordActivity } = parts.activity;
  const { startWorkflow } = parts;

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
    if (project.archivedAt) throw projectArchived();
    const priority = input.priority ?? 'none';
    if (!PRIORITIES.has(priority)) throw badRequest(sm('invalidPriority'));
    await validateAssignee(project.orgId, input.assignee);
    await validateRepo(project.id, input.repoId);

    const dedupeKey = input.dedupeKey?.trim().slice(0, 500) || null;
    let reused: Task | null = null;
    const boardId = input.boardId;
    const task = await db.begin(async (tx) => {
      const board = await resolveBoard(tx, project, boardId);
      const columns = await ensureColumns(tx, board);
      if (dedupe && dedupeKey) {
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
          source.url && isHttpUrl(source.url) ? source.url : null,
          input.context ?? {},
          safeLinks(input.links ?? []),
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
      await recordActivity(created, actor, 'created', { source: source.kind, ...externalOrigin(options.origin) }, tx);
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
        return { task: (await startWorkflow(task.id, input.startWorkflowId, actor, input.startWorkflowProvenance ? { provenance: input.startWorkflowProvenance } : {})).task, reused: false };
      } catch (err) {
        log.warn({ err, taskId: task.id }, 'tasks: could not start workflow for a new task');
        await recordActivity(task, actor, 'workflow_started', { workflowId: input.startWorkflowId, error: errorMessage(err) });
      }
    }
    return { task, reused: false };
  }

  return { createTask, createTaskDeduped };
}

export type TaskPlacement = ReturnType<typeof createTaskPlacement>;

export function createTaskPlacement(deps: Pick<TasksDeps, 'appendPosition'>, boards: Pick<TaskBoardStore, 'resolveBoard' | 'ensureColumns'>) {
  const { appendPosition } = deps;
  const { resolveBoard, ensureColumns } = boards;

  async function planPlacement(tx: Queryable, patch: UpdateTaskInput, previous: Task, plan: TaskPatchPlan): Promise<void> {
    const { sets, changes, activities } = plan;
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
  }

  return { planPlacement };
}

export interface TaskUpdateParts {
  placement: TaskPlacement;
  validation: TaskValidation;
  activity: Pick<TaskActivityLog, 'recordActivity'>;
}

export type TaskUpdates = ReturnType<typeof createTaskUpdates>;

export function createTaskUpdates(deps: TasksDeps, parts: TaskUpdateParts) {
  const { ctx, db, bus, audience, notify, loadRow, taskKey } = deps;
  const { placement } = parts;
  const { validateRepo, validateAssignee } = parts.validation;
  const { recordActivity } = parts.activity;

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
      await placement.planPlacement(tx, patch, previous, { sets, changes, activities });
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
        sets['links'] = safeLinks(patch.links);
        changes.push('links');
        edited.push('links');
      }
      if (patch.context !== undefined && JSON.stringify(patch.context) !== JSON.stringify(previous.context)) {
        sets['context'] = contextToStore(patch.context, row.context ?? {});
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
        for (const a of activities) await recordActivity(task, actor, a.kind, { ...a.data, ...externalOrigin(origin) }, tx);
      }
      return { task, previous, changes };
    });

    const { task, changes } = result;
    if (changes.length === 0) return task;
    await bus.emit('task.updated', { task, changes, origin }, audience(task.projectId));

    if (changes.includes('assignee') && task.assignee?.kind === 'user' && !sameActor(task.assignee, actor)) {
      await notify([task.assignee.id], { title: sm('notify.taskAssigned'), body: `${await taskKey(task)}: ${task.title}`, link: `/tasks/${task.id}` });
    }
    return task;
  }

  return { updateTask };
}

export type TaskMoves = ReturnType<typeof createTaskMoves>;

export function createTaskMoves(deps: TasksDeps, boards: Pick<TaskBoardStore, 'ensureColumns'>, updates: Pick<TaskUpdates, 'updateTask'>) {
  const { ctx, db, bus, audience, loadRow } = deps;
  const { ensureColumns } = boards;
  const { updateTask } = updates;

  async function moveTask(taskId: Id, input: MoveTaskInput, actor: Actor): Promise<Task> {
    const position = await db.begin(async (tx) => {
      const row = await loadRow(tx, taskId, true);
      if (!row) throw notFound(sm('taskNotFound'));
      const columns = await ensureColumns(tx, { id: row.boardId, orgId: row.orgId, projectId: row.projectId });
      if (!columns.some((c) => c.key === input.status)) throw badRequest(sm('unknownColumn', { status: input.status }));
      const others = await tx<{ id: Id; position: number }[]>`
        SELECT id, position FROM tasks WHERE board_id = ${row.boardId} AND status = ${input.status} AND id <> ${taskId} AND NOT source_hidden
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

  return { moveTask, deleteTask };
}
