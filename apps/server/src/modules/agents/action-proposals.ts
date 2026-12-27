import {
  ACTION_PROPOSAL_TTL_DAYS,
  proposedActionSchema,
  renderServerMessage,
  serverLocaleOf,
  type ActionProposal,
  type ActionProposalStatus,
  type Id,
  type ProposedAction,
  isUuid,
} from '@hive/contracts';
import { conflict, decodeJsonColumn, forbidden, HttpError, notFound, projectArchived, badRequest, sm, type ModuleContext, requirePersonInApp } from '../../sdk.ts';

interface ProposalRow {
  id: Id;
  orgId: Id;
  agentId: Id;
  channelId: Id;
  addressedTo: Id;
  action: unknown;
  reason: string;
  status: Exclude<ActionProposalStatus, 'expired'>;
  result: ActionProposal['result'];
  createdAt: Date | string;
  decidedAt: Date | string | null;
  expiresAt: Date | string;
}

export interface ProposeInput {
  orgId: Id;
  agentId: Id;
  runId: Id;
  actingUserId: Id;
  channelId: Id;
  threadId?: Id;
  conversationId?: Id;
  action: ProposedAction;
  reason: string;
}

type Outcome = NonNullable<ActionProposal['result']>;

const FALLBACK_ACTION: ProposedAction = { kind: 'create_channel', name: '', topic: '' };

function statusOf(row: ProposalRow, now = Date.now()): ActionProposalStatus {
  return row.status === 'pending' && new Date(row.expiresAt).getTime() <= now ? 'expired' : row.status;
}

function actionOf(ctx: ModuleContext, row: ProposalRow): ProposedAction {
  return decodeJsonColumn(proposedActionSchema, row.action, FALLBACK_ACTION, { log: ctx.log, column: 'agent_action_proposals.action', rowId: row.id });
}

async function itemName(ctx: ModuleContext, orgId: Id, kind: string, slug: string): Promise<string | null> {
  const marketplace = ctx.services.optional('marketplace');
  if (!marketplace) return null;
  const items = await marketplace.list({ orgId, kind: kind as never }).catch(() => []);
  return items.find((i) => i.slug === slug)?.name ?? null;
}

async function subjectName(ctx: ModuleContext, orgId: Id, action: ProposedAction): Promise<string | null> {
  if (action.kind === 'install_item') return itemName(ctx, orgId, action.itemKind, action.slug);
  if (action.kind === 'create_task') return (await ctx.identity.getProject(action.projectId))?.name ?? null;
  return null;
}

async function view(ctx: ModuleContext, row: ProposalRow): Promise<ActionProposal> {
  const action = actionOf(ctx, row);
  return {
    id: row.id,
    agentId: row.agentId,
    channelId: row.channelId,
    addressedTo: row.addressedTo,
    action,
    reason: row.reason,
    status: statusOf(row),
    subjectName: await subjectName(ctx, row.orgId, action),
    result: row.result,
    createdAt: new Date(row.createdAt).toISOString(),
    decidedAt: row.decidedAt ? new Date(row.decidedAt).toISOString() : null,
    expiresAt: new Date(row.expiresAt).toISOString(),
  };
}

export function proposalFallbackText(action: ProposedAction, subject: string | null): string {
  if (action.kind === 'install_item') return `Proposed: install the ${action.itemKind} "${subject ?? action.slug}" from the Marketplace.`;
  if (action.kind === 'create_task') return `Proposed: create the task "${action.title}"${subject ? ` in ${subject}` : ''}.`;
  return `Proposed: create the channel #${action.name}.`;
}

async function checkProposable(ctx: ModuleContext, orgId: Id, action: ProposedAction): Promise<string | null> {
  if (action.kind === 'install_item') {
    const marketplace = ctx.services.optional('marketplace');
    if (!marketplace) return 'The Marketplace is not available.';
    const item = (await marketplace.list({ orgId, kind: action.itemKind })).find((i) => i.slug === action.slug);
    if (!item) return `There is no ${action.itemKind} "${action.slug}" in the Marketplace.`;
    if (item.installed) return `"${item.name}" is already installed.`;
    return null;
  }
  if (action.kind === 'create_task') {
    const project = await ctx.identity.getProject(action.projectId);
    if (!project || project.orgId !== orgId) return 'There is no such project in this organization.';
    if (project.archivedAt) return 'The project is archived.';
  }
  return null;
}

export async function proposeAction(ctx: ModuleContext, input: ProposeInput): Promise<{ proposal: ActionProposal } | { error: string }> {
  const problem = await checkProposable(ctx, input.orgId, input.action);
  if (problem) return { error: problem };
  const chat = ctx.services.optional('chat');
  if (!chat) return { error: 'Chat is not available.' };
  const expiresAt = new Date(Date.now() + ACTION_PROPOSAL_TTL_DAYS * 86_400_000);
  const [row] = await ctx.db<ProposalRow[]>`
    INSERT INTO agent_action_proposals (org_id, agent_id, run_id, channel_id, addressed_to, action, reason, expires_at)
    VALUES (${input.orgId}, ${input.agentId}, ${input.runId}, ${input.channelId}, ${input.actingUserId}, ${ctx.db.json(input.action as never)}, ${input.reason}, ${expiresAt})
    RETURNING *`;
  const proposal = await view(ctx, row!);
  const message = await chat.postMessage({
    channelId: input.channelId,
    author: { kind: 'agent', id: input.agentId },
    body: proposalFallbackText(proposal.action, proposal.subjectName),
    orgId: input.orgId,
    onBehalfOf: input.actingUserId,
    ...(input.threadId ? { threadId: input.threadId } : {}),
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    metadata: { agentRunId: input.runId, actionProposal: { id: proposal.id } },
  });
  await ctx.db`UPDATE agent_action_proposals SET message_id = ${message.id} WHERE id = ${proposal.id}`;
  return { proposal };
}

async function visibleRow(ctx: ModuleContext, id: Id, orgId: Id, userId: Id): Promise<ProposalRow> {
  const [row] = await ctx.db<ProposalRow[]>`SELECT * FROM agent_action_proposals WHERE id = ${id} AND org_id = ${orgId}`;
  const chat = ctx.services.optional('chat');
  if (!row || !chat || !(await chat.canRead(userId, row.channelId))) throw notFound(sm('notFound'));
  return row;
}

export async function getProposal(ctx: ModuleContext, id: Id, orgId: Id, userId: Id): Promise<ActionProposal> {
  return view(ctx, await visibleRow(ctx, id, orgId, userId));
}

async function claim(ctx: ModuleContext, id: Id, orgId: Id, userId: Id): Promise<ProposalRow> {
  const row = await visibleRow(ctx, id, orgId, userId);
  if (row.addressedTo !== userId) throw forbidden(sm('permissionDenied'));
  if (statusOf(row) !== 'pending') throw conflict(sm('conflictGeneric'));
  return row;
}

async function runAction(ctx: ModuleContext, row: ProposalRow, action: ProposedAction, userId: Id): Promise<Outcome> {
  const orgId = row.orgId;
  if (action.kind === 'install_item') {
    const marketplace = ctx.services.optional('marketplace');
    if (!marketplace) throw badRequest(sm('serviceNotAvailable', { service: 'marketplace' }));
    const role = await ctx.identity.getOrgRole(userId, orgId);
    if (!role) throw forbidden(sm('permissionDenied'));
    await marketplace.install({ orgId, kind: action.itemKind, slug: action.slug, actingUserId: userId, actor: { id: userId, role } });
    return { label: (await itemName(ctx, orgId, action.itemKind, action.slug)) ?? action.slug, link: `/marketplace/item/${action.itemKind}/${action.slug}`, error: null };
  }
  if (action.kind === 'create_task') {
    const tasks = ctx.services.optional('agentTasks');
    if (!tasks) throw badRequest(sm('serviceNotAvailable', { service: 'tasks' }));
    const project = await ctx.identity.getProject(action.projectId);
    if (!project || project.orgId !== orgId) throw notFound(sm('notFound'));
    if (project.archivedAt) throw projectArchived();
    const task = await tasks.createTask(
      { orgId, projectId: project.id, title: action.title, description: action.description, context: { proposedByAgent: row.agentId } },
      { kind: 'user', id: userId },
    );
    return { label: task.title, link: `/tasks/${task.id}`, error: null };
  }
  const chat = ctx.services.optional('chat');
  if (!chat) throw badRequest(sm('serviceNotAvailable', { service: 'chat' }));
  const channel = await chat.createChannel({ orgId, userId, name: action.name, kind: 'public', ...(action.topic ? { topic: action.topic } : {}) });
  return { label: channel.name, link: `/chat/${channel.id}`, error: null };
}

async function errorText(ctx: ModuleContext, err: unknown, userId: Id): Promise<string> {
  if (err instanceof HttpError && err.ref) {
    const settings = await ctx.identity.getSettings(userId).catch(() => null);
    return renderServerMessage(serverLocaleOf(settings), err.ref);
  }
  return err instanceof Error ? err.message : String(err);
}

export async function acceptProposal(ctx: ModuleContext, id: Id, orgId: Id, userId: Id): Promise<ActionProposal> {
  const row = await claim(ctx, id, orgId, userId);
  const [claimed] = await ctx.db<ProposalRow[]>`
    UPDATE agent_action_proposals SET status = 'done', decided_at = now()
    WHERE id = ${row.id} AND status = 'pending' AND expires_at > now() RETURNING *`;
  if (!claimed) throw conflict(sm('conflictGeneric'));
  let outcome: Outcome;
  let status: 'done' | 'failed' = 'done';
  try {
    outcome = await runAction(ctx, claimed, actionOf(ctx, claimed), userId);
  } catch (err) {
    status = 'failed';
    outcome = { label: null, link: null, error: await errorText(ctx, err, userId) };
  }
  const [updated] = await ctx.db<ProposalRow[]>`
    UPDATE agent_action_proposals SET status = ${status}, result = ${ctx.db.json(outcome as never)} WHERE id = ${row.id} RETURNING *`;
  return view(ctx, updated!);
}

export async function dismissProposal(ctx: ModuleContext, id: Id, orgId: Id, userId: Id): Promise<ActionProposal> {
  const row = await claim(ctx, id, orgId, userId);
  const [updated] = await ctx.db<ProposalRow[]>`
    UPDATE agent_action_proposals SET status = 'dismissed', decided_at = now() WHERE id = ${row.id} AND status = 'pending' RETURNING *`;
  if (!updated) throw conflict(sm('conflictGeneric'));
  return view(ctx, updated);
}

export function registerActionProposalRoutes(ctx: ModuleContext): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const idOf = (req: { params: unknown }) => {
    const id = (req.params as { id?: string }).id ?? '';
    if (!isUuid(id)) throw notFound(sm('notFound'));
    return id;
  };
  app.get('/action-proposals/:id', member, async (req) => ({ proposal: await getProposal(ctx, idOf(req), auth.org(req).id, auth.user(req).id) }));
  app.post('/action-proposals/:id/accept', member, async (req) => {
    requirePersonInApp(auth.user(req));
    return { proposal: await acceptProposal(ctx, idOf(req), auth.org(req).id, auth.user(req).id) };
  });
  app.post('/action-proposals/:id/dismiss', member, async (req) => {
    requirePersonInApp(auth.user(req));
    return { proposal: await dismissProposal(ctx, idOf(req), auth.org(req).id, auth.user(req).id) };
  });
}
