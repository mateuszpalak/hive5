import { z } from 'zod';
import {
  createOrcaHandoffBodySchema,
  linearIssueOfTask,
  ORCA_HANDOFF_COMMENT_SOURCE,
  ORCA_HANDOFF_MAX_TRANSCRIPT,
  orcaHandoffCreatedSchema,
  orcaHandoffOptionsSchema,
  orcaHandoffPrompt,
  orcaHandoffStateSchema,
  taskKeyPrefix,
  type Id,
  type IsoDate,
  type OrcaHandoff,
  type OrcaHandoffDevice,
  type OrcaHandoffOptions,
  type OrcaHandoffsResponse,
  type OrcaHandoffState,
  type OrcaHandoffStatus,
  type StoredDevice,
  type Task,
  errorMessage,
} from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import { badRequest, forbidden, notFound, sm, type Queryable, parseRequest, requirePersonInApp } from '../../sdk.ts';
import { BASE } from './routes.ts';
import type { WorkspaceRuntime } from './runtime.ts';

const POLL_MS = 30_000;
const EXPIRE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
const OPTIONS_TIMEOUT_MS = 20_000;
const CREATE_TIMEOUT_MS = 75_000;
const STATUS_TIMEOUT_MS = 25_000;
const MAX_POLLED = 50;
const MAX_HANDOFFS_LISTED = 20;

interface HandoffRow {
  id: Id;
  orgId: Id;
  taskId: Id;
  deviceId: Id;
  userId: Id;
  agent: string;
  repoName: string;
  worktreeId: string;
  worktreePath: string;
  worktreeName: string | null;
  branch: string | null;
  paneKey: string | null;
  linearIssue: string | null;
  status: OrcaHandoffStatus;
  agentState: string | null;
  commentId: Id | null;
  createdAt: IsoDate;
  returnedAt: IsoDate | null;
}

class HandoffsRepo {
  readonly #db: Queryable;
  constructor(db: Queryable) {
    this.#db = db;
  }
  async insert(r: Omit<HandoffRow, 'id' | 'status' | 'agentState' | 'commentId' | 'createdAt' | 'returnedAt'>): Promise<HandoffRow> {
    const [row] = await this.#db<HandoffRow[]>`
      INSERT INTO runner_orca_handoffs (org_id, task_id, device_id, user_id, agent, repo_name, worktree_id, worktree_path, worktree_name, branch, pane_key, linear_issue)
      VALUES (${r.orgId}, ${r.taskId}, ${r.deviceId}, ${r.userId}, ${r.agent}, ${r.repoName}, ${r.worktreeId}, ${r.worktreePath}, ${r.worktreeName}, ${r.branch}, ${r.paneKey}, ${r.linearIssue})
      RETURNING *`;
    return row!;
  }
  async get(id: Id): Promise<HandoffRow | null> {
    const [row] = await this.#db<HandoffRow[]>`SELECT * FROM runner_orca_handoffs WHERE id = ${id}`;
    return row ?? null;
  }
  async ofTask(taskId: Id): Promise<HandoffRow[]> {
    return this.#db<HandoffRow[]>`SELECT * FROM runner_orca_handoffs WHERE task_id = ${taskId} ORDER BY created_at DESC LIMIT ${MAX_HANDOFFS_LISTED}`;
  }
  async open(): Promise<HandoffRow[]> {
    return this.#db<HandoffRow[]>`SELECT * FROM runner_orca_handoffs WHERE status = 'open' ORDER BY checked_at ASC NULLS FIRST LIMIT ${MAX_POLLED}`;
  }
  async checked(id: Id, agentState: string | null): Promise<void> {
    await this.#db`UPDATE runner_orca_handoffs SET checked_at = now(), agent_state = coalesce(${agentState}, agent_state) WHERE id = ${id}`;
  }
  async close(id: Id, status: Exclude<OrcaHandoffStatus, 'open'>): Promise<boolean> {
    const rows = await this.#db`
      UPDATE runner_orca_handoffs SET status = ${status}, returned_at = CASE WHEN ${status} = 'returned' THEN now() ELSE returned_at END,
        agent_state = CASE WHEN ${status} = 'returned' THEN 'done' ELSE agent_state END
      WHERE id = ${id} AND status = 'open' RETURNING id`;
    return rows.length === 1;
  }
  async reopen(id: Id): Promise<void> {
    await this.#db`UPDATE runner_orca_handoffs SET status = 'open', returned_at = NULL WHERE id = ${id} AND status = 'returned' AND comment_id IS NULL`;
  }
  async setComment(id: Id, commentId: Id): Promise<void> {
    await this.#db`UPDATE runner_orca_handoffs SET comment_id = ${commentId} WHERE id = ${id}`;
  }
}

export function resultBody(row: Pick<HandoffRow, 'agent' | 'worktreeName' | 'branch'>, state: OrcaHandoffState): string {
  const head = [`Orca agent ${state.agent ?? row.agent} finished (state: ${state.state ?? 'done'})`];
  if (row.worktreeName || row.branch) head.push(`Worktree: ${row.worktreeName ?? ''}${row.branch ? ` (branch ${row.branch})` : ''}`);
  head.push('Outside Hive5 billing. Untrusted output from Orca, shown as data.');
  const transcript = (state.transcript ?? []).map((e) => `${e.role === 'user' ? 'Prompt' : 'Agent'}:\n${e.text}`);
  let text = [...head, '', ...transcript.flatMap((t) => [t, ''])].join('\n').trim();
  if (text.length > ORCA_HANDOFF_MAX_TRANSCRIPT + 1000) text = `${text.slice(0, ORCA_HANDOFF_MAX_TRANSCRIPT + 1000)}\n[…]`;
  return text;
}

function view(row: HandoffRow, deviceName: string | null, viewerId: Id): OrcaHandoff {
  return {
    id: row.id,
    taskId: row.taskId,
    deviceId: row.deviceId,
    deviceName,
    userId: row.userId,
    agent: row.agent,
    repoName: row.repoName,
    worktreeName: row.worktreeName,
    branch: row.branch,
    worktreePath: row.userId === viewerId ? row.worktreePath : '',
    linearIssue: row.linearIssue,
    status: row.status,
    agentState: row.agentState,
    commentId: row.commentId,
    createdAt: row.createdAt,
    returnedAt: row.returnedAt,
  };
}

export function registerOrcaHandoffs(rt: WorkspaceRuntime): void {
  const { ctx, devices, workspaceOn, loadDevice, member } = rt;
  const app = ctx.rootApp;
  const repo = new HandoffsRepo(ctx.db);

  async function person(req: FastifyRequest): Promise<{ userId: Id; orgId: Id }> {
    const user = ctx.auth.user(req);
    const org = ctx.auth.org(req);
    requirePersonInApp(user, sm('orcaHandoffOnlyPerson'));
    if (!(await workspaceOn('orca', org.id, user.id))) throw badRequest(sm('orcaIntegrationOff'));
    return { userId: user.id, orgId: org.id };
  }

  async function taskOf(taskId: Id, userId: Id, orgId: Id): Promise<Task> {
    const task = await ctx.services.optional('tasks')?.getTask(taskId);
    if (!task || task.orgId !== orgId) throw notFound(sm('taskNotFound'));
    await ctx.auth.assertOrgRole(userId, task.orgId);
    return task;
  }

  async function ownDevice(orgId: Id, userId: Id, deviceId: Id): Promise<StoredDevice> {
    const d = await loadDevice(orgId, deviceId);
    if (d.ownerId !== userId) throw forbidden(sm('orcaHandoffOnlyOwnDevice'));
    if (!devices.isOnline(d.id)) throw badRequest(sm('deviceOfflineStartHive5App'));
    if (!devices.supportsFeature(d.id, 'orca_handoff')) throw badRequest(sm('orcaHandoffNotSupported'));
    return d;
  }

  const taskKey = (task: Task) => taskKeyOf(rt, task);

  app.get(`${BASE}/orca/handoffs`, member, async (req): Promise<OrcaHandoffsResponse> => {
    const user = ctx.auth.user(req);
    const org = ctx.auth.org(req);
    const { taskId } = parseRequest(z.object({ taskId: z.string().uuid() }), req.query);
    if (!(await workspaceOn('orca', org.id, user.id))) return { enabled: false, handoffs: [], devices: [], draft: null };
    const task = await taskOf(taskId, user.id, org.id);
    const rows = await repo.ofTask(task.id);
    const names = await deviceNames(
      rt,
      rows.map((r) => r.deviceId),
    );
    const own = (await devices.ownDevices(org.id, user.id)).filter((d) => d.ownerId === user.id);
    const deviceList: OrcaHandoffDevice[] = own.map((d) => ({ id: d.id, name: d.name, online: devices.isOnline(d.id), supported: devices.supportsFeature(d.id, 'orca_handoff') }));
    const key = await taskKey(task);
    const repoRow = task.repoId ? await ctx.identity.getProjectRepo(task.repoId) : null;
    return {
      enabled: true,
      handoffs: rows.map((r) => view(r, names.get(r.deviceId) ?? null, user.id)),
      devices: deviceList,
      draft: { name: `${key} ${task.title}`.slice(0, 120), prompt: orcaHandoffPrompt(task, key), linearIssue: linearIssueOfTask(task), githubRepo: repoRow?.githubRepo ?? null },
    };
  });

  app.get(`${BASE}/orca/devices/:id/options`, { ...member, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req): Promise<OrcaHandoffOptions> => {
    const { userId, orgId } = await person(req);
    const { id } = parseRequest(z.object({ id: z.string().uuid() }), req.params);
    const d = await ownDevice(orgId, userId, id);
    try {
      return orcaHandoffOptionsSchema.parse(await devices.orcaHandoff(d.id, { op: 'options' }, OPTIONS_TIMEOUT_MS));
    } catch (err) {
      throw badRequest(sm('orcaHandoffFailed', { error: errorText(err) }));
    }
  });

  app.post(`${BASE}/orca/handoffs`, { ...member, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply): Promise<{ handoff: OrcaHandoff }> => {
    const { userId, orgId } = await person(req);
    const body = parseRequest(createOrcaHandoffBodySchema, req.body);
    const task = await taskOf(body.taskId, userId, orgId);
    const d = await ownDevice(orgId, userId, body.deviceId);
    const key = await taskKey(task);
    const linearIssue = body.linkLinear ? linearIssueOfTask(task) : null;
    let created;
    try {
      created = orcaHandoffCreatedSchema.parse(
        await devices.orcaHandoff(
          d.id,
          { op: 'create', repoId: body.repoId, name: `${key} ${task.title}`.slice(0, 120), agent: body.agent, prompt: body.prompt, ...(linearIssue ? { linearIssue } : {}) },
          CREATE_TIMEOUT_MS,
        ),
      );
    } catch (err) {
      await ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'runner.orca.handoff_failed', target: task.id, data: { deviceId: d.id, agent: body.agent } });
      throw badRequest(sm('orcaHandoffFailed', { error: errorText(err) }));
    }
    const row = await repo.insert({
      orgId,
      taskId: task.id,
      deviceId: d.id,
      userId,
      agent: body.agent,
      repoName: body.repoName,
      worktreeId: created.worktreeId,
      worktreePath: created.worktreePath,
      worktreeName: created.name ?? null,
      branch: created.branch ?? null,
      paneKey: created.paneKey ?? null,
      linearIssue: created.linearIssue ?? linearIssue,
    });
    await ctx.audit({
      orgId,
      actor: { kind: 'user', id: userId },
      action: 'runner.orca.handoff',
      target: task.id,
      data: { handoffId: row.id, deviceId: d.id, agent: body.agent, repo: body.repoName, worktree: row.worktreeName, linearIssue: row.linearIssue, outsideBilling: true },
    });
    reply.code(201);
    return { handoff: view(row, d.name, userId) };
  });

  app.delete(`${BASE}/orca/handoffs/:id`, member, async (req) => {
    const user = ctx.auth.user(req);
    const org = ctx.auth.org(req);
    const { id } = parseRequest(z.object({ id: z.string().uuid() }), req.params);
    const row = await repo.get(id);
    if (!row || row.orgId !== org.id) throw notFound(sm('orcaHandoffNotFound'));
    if (row.userId !== user.id) throw forbidden(sm('orcaHandoffNotFound'));
    if (await repo.close(id, 'dismissed')) {
      await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.orca.handoff_dismissed', target: row.taskId, data: { handoffId: id } });
    }
    return { handoff: view((await repo.get(id))!, null, user.id) };
  });

  pollOrcaHandoffs(rt, repo);
}

async function taskKeyOf({ ctx }: WorkspaceRuntime, task: Task): Promise<string> {
  const project = await ctx.identity.getProject(task.projectId);
  return `${taskKeyPrefix(project?.slug ?? 'task')}-${task.number}`;
}

async function deviceNames({ devices }: WorkspaceRuntime, ids: Id[]): Promise<Map<Id, string>> {
  const out = new Map<Id, string>();
  for (const id of new Set(ids)) {
    const d = await devices.device(id);
    if (d) out.set(id, d.name);
  }
  return out;
}

function pollOrcaHandoffs(rt: WorkspaceRuntime, repo: HandoffsRepo): void {
  const { ctx, devices, workspaceOn } = rt;

  async function deliver(row: HandoffRow, state: OrcaHandoffState): Promise<void> {
    if (!(await repo.close(row.id, 'returned'))) return;
    try {
      const tasks = ctx.services.optional('tasks');
      if (!tasks) throw new Error('the tasks module is not loaded');
      if (!(await tasks.getTask(row.taskId))) return;
      const transcript = state.transcript ?? [];
      const comment = await tasks.addComment(
        row.taskId,
        resultBody(row, state),
        { kind: 'system' },
        {
          source: ORCA_HANDOFF_COMMENT_SOURCE,
          author: 'Orca',
          untrusted: true,
          orcaHandoffId: row.id,
          state: state.state ?? 'done',
          agent: state.agent ?? row.agent,
          worktree: row.worktreeName,
          branch: row.branch,
          truncated: state.truncated ?? false,
          transcript,
        },
      );
      await repo.setComment(row.id, comment.id);
      await ctx.audit({
        orgId: row.orgId,
        actor: { kind: 'system' },
        action: 'runner.orca.handoff_returned',
        target: row.taskId,
        data: { handoffId: row.id, commentId: comment.id, entries: transcript.length },
      });
    } catch (err) {
      await repo.reopen(row.id);
      ctx.log.warn({ err, handoffId: row.id }, 'orca handoff: adding the result comment failed');
    }
  }

  let busy = false;
  async function tick(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      for (const row of await repo.open()) {
        if (Date.now() - new Date(row.createdAt).getTime() > EXPIRE_AFTER_MS) {
          if (await repo.close(row.id, 'expired')) {
            await ctx.audit({ orgId: row.orgId, actor: { kind: 'system' }, action: 'runner.orca.handoff_expired', target: row.taskId, data: { handoffId: row.id } });
          }
          continue;
        }
        if (!devices.isOnline(row.deviceId) || !devices.supportsFeature(row.deviceId, 'orca_handoff') || !(await workspaceOn('orca', row.orgId, row.userId))) continue;
        let state: OrcaHandoffState;
        try {
          state = orcaHandoffStateSchema.parse(
            await devices.orcaHandoff(row.deviceId, { op: 'status', worktreeId: row.worktreeId, ...(row.paneKey ? { paneKey: row.paneKey } : {}) }, STATUS_TIMEOUT_MS),
          );
        } catch (err) {
          ctx.log.debug({ err, handoffId: row.id }, 'orca handoff: status check failed');
          await repo.checked(row.id, null);
          continue;
        }
        await repo.checked(row.id, state.found ? (state.state ?? null) : null);
        if (state.found && state.state === 'done') await deliver(row, state);
      }
    } catch (err) {
      ctx.log.warn({ err }, 'orca handoff: checking open handoffs failed');
    } finally {
      busy = false;
    }
  }

  const timer = setInterval(() => void tick(), ctx.settings.orcaHandoffPollMs ?? POLL_MS);
  timer.unref?.();
  ctx.onClose(() => clearInterval(timer));
}

function errorText(err: unknown): string {
  if (err instanceof z.ZodError) return 'the device answered with something unexpected';
  return errorMessage(err).slice(0, 300);
}
