import type { Actor, Id, Project } from '@hive/contracts';
import { DEFAULT_TASK_BOARD_NAME, errorMessage } from '@hive/contracts';
import type { Queryable, ServerLocale } from '../../../sdk.ts';
import { badRequest, HttpError, notFound, projectArchived, sm, renderServerMessage } from '../../../sdk.ts';
import { BOARD_SLUG_RE, boardSlugFromName, defaultColumns, MAX_BOARDS, normalizeColumns, POSITION_STEP, statusOnBoard } from '../board.ts';
import { BOARD_COLS, COLUMN_COLS, rowToBoard, rowToColumn, type BoardRow, type ColumnRow } from '../repo.ts';
import type { TaskBoard, TaskColumn } from '../types.ts';
import type { TasksDeps } from './deps.ts';

export interface BoardInput {
  name?: string;
  slug?: string;
  description?: string;
  team?: string | null;
  defaultRepoIds?: Id[];
  linearTeam?: string | null;
}

export const LINEAR_TEAM_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const MAX_BOARD_REPOS = 20;

export type TaskBoardStore = ReturnType<typeof createTaskBoardStore>;

export function createTaskBoardStore(deps: Pick<TasksDeps, 'ctx' | 'db' | 'bus' | 'audience'>) {
  const { ctx, db, bus, audience } = deps;
  const seedingProjects = new Map<Id, Promise<void>>();

  async function requireProject(projectId: Id, orgId?: Id): Promise<Project> {
    await seedingProjects.get(projectId)?.catch(() => {});
    const project = await ctx.identity.getProject(projectId);
    if (!project || (orgId && project.orgId !== orgId)) throw notFound(sm('projectNotFound'));
    return project;
  }

  async function selectBoards(q: Queryable, projectId: Id): Promise<TaskBoard[]> {
    const rows = await q.unsafe<BoardRow[]>(`SELECT ${BOARD_COLS} FROM task_boards WHERE project_id = $1 ORDER BY position, created_at`, [projectId]);
    return rows.map(rowToBoard);
  }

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

  async function emitBoards(project: Pick<Project, 'id' | 'orgId'>): Promise<TaskBoard[]> {
    const boards = await selectBoards(db, project.id);
    await bus.emit('task.boards.updated', { orgId: project.orgId, projectId: project.id, boards }, audience(project.id));
    return boards;
  }

  return { requireProject, ensureBoards, resolveBoard, insertColumns, ensureColumns, columnsOf, listBoards, getBoard, seedProject, emitBoards };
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

function slugConflict(err: unknown): never {
  const e = err as { code?: string; constraint_name?: string };
  if (e.code === '23505' && e.constraint_name === 'task_boards_linear_team') throw new HttpError(409, 'conflict', sm('linearTeamAlreadyAssignedAnotherBoard'));
  if (e.code === '23505') throw new HttpError(409, 'conflict', sm('boardIdentifierAlreadyExistsProject'));
  throw err;
}

export function createTaskBoardEditor(
  deps: Pick<TasksDeps, 'ctx' | 'db'>,
  store: Pick<TaskBoardStore, 'requireProject' | 'ensureBoards' | 'insertColumns' | 'ensureColumns' | 'getBoard' | 'emitBoards'>,
) {
  const { ctx, db } = deps;
  const { requireProject, ensureBoards, insertColumns, ensureColumns, getBoard, emitBoards } = store;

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

  async function createBoard(projectId: Id, input: BoardInput & { name: string; copyColumnsFrom?: Id | null }, actor: Actor): Promise<TaskBoard> {
    const project = await requireProject(projectId);
    if (project.archivedAt) throw projectArchived();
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

  return { createBoard, updateBoard };
}

export function createTaskBoardLayout(
  deps: Pick<TasksDeps, 'ctx' | 'db' | 'bus' | 'audience' | 'appendPosition' | 'getTask'>,
  store: Pick<TaskBoardStore, 'requireProject' | 'ensureBoards' | 'resolveBoard' | 'ensureColumns' | 'getBoard' | 'emitBoards'>,
) {
  const { ctx, db, bus, audience, appendPosition, getTask } = deps;
  const { requireProject, ensureBoards, resolveBoard, ensureColumns, getBoard, emitBoards } = store;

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
      throw badRequest(errorMessage(err));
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

  return { setColumns, reorderBoards, deleteBoard };
}
