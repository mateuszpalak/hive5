import { toJsonObject, type Id, type JsonObject, type ProjectSettings, type Task, type UpdateTaskInput } from '@hive/contracts';
import { resolveStatus } from './plugin.ts';
import { storedLinearContext, storedLinearObject } from './stored-json.ts';
import { hiddenInProject, repoForRefs, routeIssue, teamMatches, type IssueTarget, type RoutingBoard, type RoutingProject } from './routing.ts';
import { LINEAR, SYSTEM, type LinearDeps, type LinearIssueLike, type LinearTaskContext, type LinearTaskFieldsLike, type ParsedWebhookLike, type Ready } from './types.ts';

type Applied = 'created' | 'updated' | 'skipped';

export async function orgProjects(d: LinearDeps, orgId: Id): Promise<RoutingProject[]> {
  return d.ctx.db<{ id: Id; slug: string; settings: ProjectSettings }[]>`
    SELECT id, slug, settings FROM projects WHERE org_id = ${orgId} AND archived_at IS NULL ORDER BY created_at`;
}

async function boardsOf(d: LinearDeps, projectIds: Id[]): Promise<RoutingBoard[]> {
  const lists = await Promise.all(projectIds.map((id) => d.tasks().listBoards(id)));
  return lists.flat().map((b) => ({ id: b.id, projectId: b.projectId, slug: b.slug, name: b.name, linearTeam: b.linearTeam ?? null }));
}

async function resolveTarget(d: LinearDeps, r: Ready, fields: LinearTaskFieldsLike): Promise<IssueTarget | null> {
  const orgId = r.appCtx.orgId;
  const projects = await orgProjects(d, orgId);
  const target = routeIssue(
    fields,
    r.settings,
    projects,
    await boardsOf(
      d,
      projects.map((p) => p.id),
    ),
  );
  if (!target) d.ctx.log.debug({ orgId, issue: fields.identifier, team: fields.teamKey }, 'tasks/linear: no project decides for this issue, skipped');
  return target;
}

async function teamBoard(d: LinearDeps, projectId: Id, fields: Pick<LinearTaskFieldsLike, 'teamId' | 'teamKey'>): Promise<Id | null> {
  const boards = await d.tasks().listBoards(projectId);
  return boards.find((b) => teamMatches(b.linearTeam ?? null, fields))?.id ?? null;
}

async function mappedRepo(d: LinearDeps, projectId: Id, fields: LinearTaskFieldsLike): Promise<Id | null> {
  if (!fields.repoRefs?.length) return null;
  return repoForRefs(fields.repoRefs, await d.ctx.identity.listProjectRepos(projectId));
}

async function userIdByEmail(d: LinearDeps, orgId: Id, email: string | null): Promise<Id | null> {
  if (!email) return null;
  const [row] = await d.ctx.db<{ userId: Id }[]>`
    SELECT m.user_id FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ${orgId} AND lower(u.email) = ${email.toLowerCase()}`;
  return row?.userId ?? null;
}

function linearContext(fields: LinearTaskFieldsLike, issue: LinearIssueLike): LinearTaskContext {
  const state = issue['state'] as { id?: string } | null | undefined;
  const project = issue['project'] as { name?: string } | null | undefined;
  return {
    identifier: fields.identifier,
    url: fields.url,
    stateId: state?.id ?? null,
    stateName: fields.stateName,
    teamId: fields.teamId,
    teamKey: fields.teamKey,
    assigneeEmail: fields.assigneeEmail,
    projectId: fields.linearProjectId,
    projectName: project?.name ?? null,
    updatedAt: fields.updatedAt,
  };
}

async function updateExisting(d: LinearDeps, r: Ready, existing: Task, fields: LinearTaskFieldsLike, lin: LinearTaskContext): Promise<Applied> {
  const prev = storedLinearContext(existing.context, d.ctx.log, existing.id);
  if (prev?.projectId !== undefined && prev.updatedAt && fields.updatedAt && prev.updatedAt >= fields.updatedAt && prev.stateId === lin.stateId) return 'skipped';
  const patch: UpdateTaskInput = {
    title: fields.title,
    description: fields.description,
    priority: fields.priority,
    labels: fields.labels,
    dueAt: fields.dueAt,
    context: { ...existing.context, linear: toJsonObject({ ...lin }) },
  };
  let boardId = existing.boardId;
  if (prev && (prev.teamId ?? null) !== (lin.teamId ?? null) && (lin.teamId || lin.teamKey)) {
    const target = await teamBoard(d, existing.projectId, fields);
    if (target && target !== existing.boardId) {
      patch.boardId = target;
      boardId = target;
    }
  }
  if (!prev || prev.stateId !== lin.stateId || boardId !== existing.boardId) {
    const columns = await d.tasks().listColumns(existing.projectId, boardId);
    patch.status = resolveStatus(columns, fields);
  }
  const labelsChanged = existing.labels.length !== fields.labels.length || existing.labels.some((l, i) => l !== fields.labels[i]);
  if (!existing.repoId && labelsChanged) {
    const repoId = await mappedRepo(d, existing.projectId, fields);
    if (repoId) patch.repoId = repoId;
  }
  if (!prev || prev.assigneeEmail !== fields.assigneeEmail) {
    const uid = await userIdByEmail(d, r.appCtx.orgId, fields.assigneeEmail);
    if (uid) patch.assignee = { kind: 'user', id: uid };
    else if (!fields.assigneeEmail && existing.assignee?.kind === 'user') patch.assignee = null;
  }
  const hidden = hiddenInProject(existing.projectId, lin.projectId, await orgProjects(d, existing.orgId));
  if (hidden !== (existing.hidden ?? false)) await d.sync().setHidden([existing.id], hidden);
  await d.sync().updateTask(existing.id, patch, SYSTEM, LINEAR);
  return 'updated';
}

async function createNew(d: LinearDeps, r: Ready, fields: LinearTaskFieldsLike, lin: LinearTaskContext): Promise<Applied> {
  const orgId = r.appCtx.orgId;
  if (fields.archived) return 'skipped';
  const target = await resolveTarget(d, r, fields);
  if (!target) return 'skipped';
  const { projectId } = target;
  const boardId = target.boardId ?? undefined;
  const columns = await d.tasks().listColumns(projectId, boardId);
  const uid = await userIdByEmail(d, orgId, fields.assigneeEmail);
  const repoId = await mappedRepo(d, projectId, fields);
  const task = await d.sync().createTask(
    {
      orgId,
      projectId,
      ...(boardId ? { boardId } : {}),
      ...(repoId ? { repoId } : {}),
      title: fields.title,
      description: fields.description,
      status: resolveStatus(columns, fields),
      priority: fields.priority,
      labels: fields.labels,
      dueAt: fields.dueAt,
      assignee: uid ? { kind: 'user', id: uid } : null,
      source: { kind: 'linear', externalId: fields.externalId, url: fields.url },
      context: { linear: toJsonObject(lin) },
      links: [{ kind: 'url', url: fields.url, title: `Linear ${fields.identifier}` }],
    },
    SYSTEM,
    LINEAR,
  );
  await d.sync().recordActivity(task, SYSTEM, 'linear_synced', { identifier: fields.identifier });
  return 'created';
}

export async function applyIssue(d: LinearDeps, r: Ready, issue: LinearIssueLike): Promise<Applied> {
  const orgId = r.appCtx.orgId;
  const fields = r.plugin.taskSync.toTaskFields(issue, r.settings);
  if (await d.sync().isTombstoned(orgId, 'linear', fields.externalId)) return 'skipped';
  const lin = linearContext(fields, issue);
  const existing = await d.sync().findBySource(orgId, 'linear', fields.externalId);
  return existing ? updateExisting(d, r, existing, fields, lin) : createNew(d, r, fields, lin);
}

async function applyIssueEvent(d: LinearDeps, r: Ready, parsed: ParsedWebhookLike): Promise<string> {
  const id = typeof parsed.data['id'] === 'string' ? parsed.data['id'] : null;
  if (!id) return 'skipped';
  if (parsed.action === 'remove') {
    const task = await d.sync().findBySource(r.appCtx.orgId, 'linear', id);
    if (!task) return 'skipped';
    const lin = storedLinearObject(task.context, d.ctx.log, task.id);
    await d.sync().updateTask(task.id, { context: { ...task.context, linear: { ...lin, removed: true } } }, SYSTEM, { ...LINEAR, silent: true });
    await d.sync().recordActivity(task, SYSTEM, 'linear_removed', { identifier: typeof lin['identifier'] === 'string' ? lin['identifier'] : id });
    return 'removed';
  }
  let issue: LinearIssueLike | null = null;
  try {
    issue = await r.plugin.taskSync.getIssue(r.appCtx, id);
  } catch (err) {
    d.ctx.log.debug({ err }, 'tasks/linear: issue fetch failed, using webhook payload');
  }
  issue ??= r.plugin.taskSync.issueFromWebhook(parsed);
  if (!issue) return 'skipped';
  return applyIssue(d, r, issue);
}

async function applyCommentEvent(d: LinearDeps, r: Ready, parsed: ParsedWebhookLike): Promise<string> {
  if (parsed.action !== 'create') return 'skipped';
  const data = parsed.data;
  const issueId =
    typeof data['issueId'] === 'string' ? data['issueId'] : typeof (data['issue'] as JsonObject | undefined)?.['id'] === 'string' ? ((data['issue'] as JsonObject)['id'] as string) : null;
  const body = typeof data['body'] === 'string' ? data['body'] : '';
  const commentId = typeof data['id'] === 'string' ? data['id'] : null;
  if (!issueId || !body.trim() || !commentId) return 'skipped';
  const task = await d.sync().findBySource(r.appCtx.orgId, 'linear', issueId);
  if (!task) return 'skipped';
  const existing = await d.tasks().listComments(task.id);
  if (existing.some((c) => c.metadata['linearCommentId'] === commentId)) return 'skipped';
  const author = (data['user'] as JsonObject | undefined)?.['name'];
  await d.tasks().addComment(task.id, body, SYSTEM, { source: 'linear', linearCommentId: commentId, ...(typeof author === 'string' ? { author } : {}) });
  return 'commented';
}

export async function applyParsed(d: LinearDeps, r: Ready, parsed: ParsedWebhookLike): Promise<string> {
  try {
    if (parsed.type === 'Issue') return await applyIssueEvent(d, r, parsed);
    if (parsed.type === 'Comment') return await applyCommentEvent(d, r, parsed);
    return 'ignored';
  } catch (err) {
    d.ctx.log.warn({ err, event: parsed.event }, 'tasks/linear: webhook apply failed');
    return 'error';
  }
}
