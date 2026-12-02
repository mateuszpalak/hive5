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
  type ExternalWorkspaceSource,
  type Id,
  type IsoDate,
  type OrcaHandoff,
  type OrcaHandoffDevice,
  type OrcaHandoffOptions,
  type OrcaHandoffsResponse,
  type OrcaHandoffState,
  type OrcaHandoffStatus,
  type Task,
} from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import { badRequest, forbidden, notFound, sm, type ModuleContext, type Queryable } from '../../sdk.ts';
import type { RunnerHub } from './hub.ts';
import type { DeviceRecord, DevicesRepo } from './repo.ts';

/**
 * PLQ-546 (D54, docs/HIVE5-CORE.md §17.9): "Open in Orca" on a task.
 *
 *   GET    /api/runners/orca/handoffs?taskId=         the task's handoffs, the caller's devices, the dialog's draft
 *   GET    /api/runners/orca/devices/:id/options      Orca's repositories and agents on the caller's own device
 *   POST   /api/runners/orca/handoffs                 a person hands the task over (outside Hive5 billing)
 *   DELETE /api/runners/orca/handoffs/:id             stop waiting for the result (the person who handed it over)
 *
 * Only a person (never an API token), only on their own online device, only with the `orca`
 * experimental feature on. The agent runs on the person's own accounts in Orca, outside
 * `resolveRunPayer` (D9); Hive5 never approves anything in Orca (D5). While a handoff is `open` the
 * server asks the device every `HIVE_ORCA_HANDOFF_POLL_MS` (30 s) where the agent is; once it is
 * `done` its state and transcript become **one** comment on the task (claimed with a conditional
 * update, so two servers or two ticks cannot add two), marked `untrusted`: shown as text, never
 * as instructions. The task is never closed or moved.
 */

const POLL_MS = 30_000;
/** an open handoff whose agent never reports done stops being polled after this long */
const EXPIRE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
const OPTIONS_TIMEOUT_MS = 20_000;
/** the device waits up to 60 s for `orca worktree create` */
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
  /** open handoffs, the longest unchecked first */
  async open(): Promise<HandoffRow[]> {
    return this.#db<HandoffRow[]>`SELECT * FROM runner_orca_handoffs WHERE status = 'open' ORDER BY checked_at ASC NULLS FIRST LIMIT ${MAX_POLLED}`;
  }
  async checked(id: Id, agentState: string | null): Promise<void> {
    await this.#db`UPDATE runner_orca_handoffs SET checked_at = now(), agent_state = coalesce(${agentState}, agent_state) WHERE id = ${id}`;
  }
  /** open → another status; false when it was not open any more (someone else got there first) */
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

/** The comment's plain-text body: what Orca reported, as data (the web shows it as text). */
export function resultBody(row: Pick<HandoffRow, 'agent' | 'worktreeName' | 'branch'>, state: OrcaHandoffState): string {
  const head = [`Orca agent ${state.agent ?? row.agent} finished (state: ${state.state ?? 'done'})`];
  if (row.worktreeName || row.branch) head.push(`Worktree: ${row.worktreeName ?? ''}${row.branch ? ` (branch ${row.branch})` : ''}`);
  head.push('Outside Hive5 billing. Untrusted output from Orca, shown as data.');
  const transcript = (state.transcript ?? []).map((e) => `${e.role === 'user' ? 'Prompt' : 'Agent'}:\n${e.text}`);
  let text = [...head, '', ...transcript.flatMap((t) => [t, ''])].join('\n').trim();
  if (text.length > ORCA_HANDOFF_MAX_TRANSCRIPT + 1000) text = `${text.slice(0, ORCA_HANDOFF_MAX_TRANSCRIPT + 1000)}\n[…]`;
  return text;
}

function view(row: HandoffRow, deviceName: string | null): OrcaHandoff {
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
    worktreePath: row.worktreePath,
    linearIssue: row.linearIssue,
    status: row.status,
    agentState: row.agentState,
    commentId: row.commentId,
    createdAt: row.createdAt,
    returnedAt: row.returnedAt,
  };
}

export interface OrcaHandoffDeps {
  hub: RunnerHub;
  devices: DevicesRepo;
  workspaceOn(source: ExternalWorkspaceSource, orgId: Id, userId: Id): Promise<boolean>;
  loadDevice(orgId: Id, id: Id): Promise<DeviceRecord>;
}

export function registerOrcaHandoffs(ctx: ModuleContext, deps: OrcaHandoffDeps): void {
  const { hub, devices, workspaceOn, loadDevice } = deps;
  const repo = new HandoffsRepo(ctx.db);
  const member = { preHandler: ctx.auth.requireOrgRole('member') };

  /** only a person in the app (an API token is how agents and scripts call Hive5) with Orca on */
  async function person(req: FastifyRequest): Promise<{ userId: Id; orgId: Id }> {
    const user = ctx.auth.user(req);
    const org = ctx.auth.org(req);
    if (user.client === 'api') throw forbidden(sm('orcaHandoffOnlyPerson'));
    if (!(await workspaceOn('orca', org.id, user.id))) throw badRequest(sm('orcaIntegrationOff'));
    return { userId: user.id, orgId: org.id };
  }

  async function taskOf(taskId: Id, userId: Id, orgId: Id): Promise<Task> {
    const task = await ctx.services.optional('tasks')?.getTask(taskId);
    if (!task || task.orgId !== orgId) throw notFound(sm('taskNotFound'));
    await ctx.auth.assertOrgRole(userId, task.orgId);
    return task;
  }

  async function ownDevice(orgId: Id, userId: Id, deviceId: Id): Promise<DeviceRecord> {
    const d = await loadDevice(orgId, deviceId);
    if (d.ownerId !== userId) throw forbidden(sm('orcaHandoffOnlyOwnDevice'));
    if (!hub.isOnline(d.id)) throw badRequest(sm('deviceOfflineStartHive5App'));
    if (!hub.supportsOrcaHandoff(d.id)) throw badRequest(sm('orcaHandoffNotSupported'));
    return d;
  }

  async function taskKey(task: Task): Promise<string> {
    const project = await ctx.identity.getProject(task.projectId);
    return `${taskKeyPrefix(project?.slug ?? 'task')}-${task.number}`;
  }

  async function deviceNames(ids: Id[]): Promise<Map<Id, string>> {
    const out = new Map<Id, string>();
    for (const id of new Set(ids)) {
      const d = await devices.get(id);
      if (d) out.set(id, d.name);
    }
    return out;
  }

  ctx.app.get('/orca/handoffs', member, async (req): Promise<OrcaHandoffsResponse> => {
    const user = ctx.auth.user(req);
    const org = ctx.auth.org(req);
    const { taskId } = z.object({ taskId: z.string().uuid() }).parse(req.query);
    if (!(await workspaceOn('orca', org.id, user.id))) return { enabled: false, handoffs: [], devices: [], draft: null };
    const task = await taskOf(taskId, user.id, org.id);
    const rows = await repo.ofTask(task.id);
    const names = await deviceNames(rows.map((r) => r.deviceId));
    const own = (await devices.usableBy(org.id, user.id)).filter((d) => d.ownerId === user.id);
    const deviceList: OrcaHandoffDevice[] = own.map((d) => ({ id: d.id, name: d.name, online: hub.isOnline(d.id), supported: hub.supportsOrcaHandoff(d.id) }));
    const key = await taskKey(task);
    const repoRow = task.repoId ? await ctx.identity.getProjectRepo(task.repoId) : null;
    return {
      enabled: true,
      handoffs: rows.map((r) => view(r, names.get(r.deviceId) ?? null)),
      devices: deviceList,
      draft: { name: `${key} ${task.title}`.slice(0, 120), prompt: orcaHandoffPrompt(task, key), linearIssue: linearIssueOfTask(task), githubRepo: repoRow?.githubRepo ?? null },
    };
  });

  ctx.app.get('/orca/devices/:id/options', { ...member, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req): Promise<OrcaHandoffOptions> => {
    const { userId, orgId } = await person(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const d = await ownDevice(orgId, userId, id);
    try {
      return orcaHandoffOptionsSchema.parse(await hub.orcaHandoff(d.id, { op: 'options' }, OPTIONS_TIMEOUT_MS));
    } catch (err) {
      throw badRequest(sm('orcaHandoffFailed', { error: errorText(err) }));
    }
  });

  ctx.app.post('/orca/handoffs', { ...member, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply): Promise<{ handoff: OrcaHandoff }> => {
    const { userId, orgId } = await person(req);
    const body = createOrcaHandoffBodySchema.parse(req.body);
    const task = await taskOf(body.taskId, userId, orgId);
    const d = await ownDevice(orgId, userId, body.deviceId);
    const key = await taskKey(task);
    // only the task's own Linear issue is ever linked (never one the caller names)
    const linearIssue = body.linkLinear ? linearIssueOfTask(task) : null;
    let created;
    try {
      created = orcaHandoffCreatedSchema.parse(
        await hub.orcaHandoff(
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
    // the prompt is not audited (it is in the task and in Orca); outside Hive5 billing (D9, D54)
    await ctx.audit({
      orgId,
      actor: { kind: 'user', id: userId },
      action: 'runner.orca.handoff',
      target: task.id,
      data: { handoffId: row.id, deviceId: d.id, agent: body.agent, repo: body.repoName, worktree: row.worktreeName, linearIssue: row.linearIssue, outsideBilling: true },
    });
    reply.code(201);
    return { handoff: view(row, d.name) };
  });

  ctx.app.delete('/orca/handoffs/:id', member, async (req) => {
    const user = ctx.auth.user(req);
    const org = ctx.auth.org(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const row = await repo.get(id);
    if (!row || row.orgId !== org.id) throw notFound(sm('orcaHandoffNotFound'));
    if (row.userId !== user.id) throw forbidden(sm('orcaHandoffNotFound'));
    if (await repo.close(id, 'dismissed')) {
      await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.orca.handoff_dismissed', target: row.taskId, data: { handoffId: id } });
    }
    return { handoff: view((await repo.get(id))!, null) };
  });

  // ---- the way back: one comment per handoff ----------------------------------------------------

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
      // the comment did not land: try again on the next tick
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
        // the device's owner switched Orca off: Hive5 does not look at Orca for them
        if (!hub.isOnline(row.deviceId) || !hub.supportsOrcaHandoff(row.deviceId) || !(await workspaceOn('orca', row.orgId, row.userId))) continue;
        let state: OrcaHandoffState;
        try {
          state = orcaHandoffStateSchema.parse(await hub.orcaHandoff(row.deviceId, { op: 'status', worktreeId: row.worktreeId, ...(row.paneKey ? { paneKey: row.paneKey } : {}) }, STATUS_TIMEOUT_MS));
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

  const timer = setInterval(() => void tick(), ctx.config.modules.orcaHandoffPollMs ?? POLL_MS);
  timer.unref?.();
  ctx.onClose(() => clearInterval(timer));
}

function errorText(err: unknown): string {
  if (err instanceof z.ZodError) return 'the device answered with something unexpected';
  return (err as Error).message.slice(0, 300);
}
