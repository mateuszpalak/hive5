import type { Id } from '@hive/contracts';
import type { ModuleContext, ServerMessage } from '../../../sdk.ts';
import { renderServerMessage, sm } from '../../../sdk.ts';
import { toStr } from '../expression.ts';
import { parseCriteriaChecklist } from '../gate-rules.ts';
import { extraDeciders, loadRuleLevels, memberMaps, resolveCiTarget, resolveCiTargetRepo } from '../gates.ts';
import { classifyEdge, type GraphIndex } from '../graph.ts';
import * as store from '../store.ts';
import type { RunRow } from '../types.ts';
import { taskAssignee } from './actors.ts';
import type { ExecContext, Executor } from './context.ts';
import { num, s } from './util.ts';

export async function resolveApprovers(ctx: ModuleContext, run: RunRow, spec: unknown, scope?: Record<string, unknown>): Promise<Id[]> {
  const members = await ctx.identity.listMembers(run.orgId);
  const memberIds = new Set(members.map((m) => m.userId));
  const admins = members.filter((m) => m.role === 'admin' || m.role === 'owner').map((m) => m.userId);
  const starter = run.startedByKind === 'user' && run.startedById ? run.startedById : run.actingUserId;
  const out = new Set<Id>();
  const add = (v: unknown) => {
    if (v === 'project_admins' || v === 'org_admins' || v === 'admins') admins.forEach((id) => out.add(id));
    else if (v === 'starter' || v === 'workflow_starter') {
      if (starter) out.add(starter);
    } else if (v === 'task_assignee') {
      const a = taskAssignee(scope);
      if (a?.kind === 'user' && memberIds.has(a.id)) out.add(a.id);
    } else if (typeof v === 'string' && memberIds.has(v)) out.add(v);
    else if (v && typeof v === 'object' && (v as Record<string, unknown>)['kind'] === 'user') add((v as Record<string, unknown>)['id']);
  };
  if (Array.isArray(spec)) spec.forEach(add);
  else add(spec);
  if (out.size === 0 && starter && memberIds.has(starter)) out.add(starter);
  if (out.size === 0) members.filter((m) => m.role === 'owner').forEach((m) => out.add(m.userId));
  return [...out];
}

export function rejectPathExists(idx: GraphIndex, nodeId: string): boolean {
  return (idx.outgoing.get(nodeId) ?? []).some((e) => {
    const k = classifyEdge(e, 'approval');
    return (k.kind === 'decision' && k.decision === 'reject') || k.kind === 'else' || k.kind === 'expression';
  });
}

export function dmPeer(ec: Pick<ExecContext, 'run' | 'scope'>, approverId: Id): { kind: 'user' | 'agent'; id: Id } | null {
  const starter = ec.run.startedByKind === 'user' ? ec.run.startedById : ec.run.actingUserId;
  if (starter && starter !== approverId) return { kind: 'user', id: starter };
  const steps = (ec.scope['steps'] ?? {}) as Record<string, Record<string, unknown>>;
  const agentId = Object.values(steps)
    .filter((st) => typeof st['agentId'] === 'string' && st['status'] === 'succeeded')
    .map((st) => st['agentId'] as string)
    .at(-1);
  return agentId ? { kind: 'agent', id: agentId } : null;
}

export const approvalExecutor: Executor = async (ec) => {
  const approverIds = await resolveApprovers(ec.ctx, ec.run, ec.node.config['approvers'], ec.scope);
  const title = s(ec.input['title']) || ec.node.label || 'Approval';
  const criteria = s(ec.input['criteria']);
  const required = (Array.isArray(ec.input['requiredArtifacts']) ? ec.input['requiredArtifacts'] : []).map(toStr).filter(Boolean);
  const mode = ec.input['mode'] === 'all' ? 'all' : 'any';
  const minRaw = num(ec.input['minApprovals'], 0);
  const minApprovals = minRaw > 1 ? Math.min(Math.floor(minRaw), approverIds.length) : null;
  const ruleLevels = await loadRuleLevels(ec.ctx.db, ec.run, ec.input);
  const { roles } = await memberMaps(ec.ctx, ec.run.orgId);
  const deciderIds = extraDeciders(approverIds, ruleLevels, roles);
  const approval = await store.insertApproval(ec.ctx.db, {
    runId: ec.run.id,
    stepId: ec.step.id,
    orgId: ec.run.orgId,
    nodeId: ec.node.id,
    title,
    criteria,
    approverIds,
    mode,
    minApprovals: minApprovals && minApprovals > 1 ? minApprovals : null,
    requiredArtifacts: required,
    ruleLevels,
    checklist: parseCriteriaChecklist(criteria),
    ciTarget: await resolveCiTargetRepo(ec.ctx, ec.run, resolveCiTarget(ec.input, ec.run.context)),
    deciderIds,
  });
  await ec.setMeta({ approvalId: approval.id, approverIds });
  ec.log(`Waiting for a decision: ${approverIds.length} approver(s)${mode === 'all' ? ' (all required)' : minApprovals && minApprovals > 1 ? ` (${minApprovals} required)` : ''}`);
  if (ec.refreshGate) {
    await ec.refreshGate(approval.id).catch((err: unknown) => ec.ctx.log.warn({ err, runId: ec.run.id }, 'gate rules evaluation failed'));
  }
  const notifyIds = [...new Set([...approverIds, ...deciderIds])];

  const link = `/workflows/runs/${ec.run.id}`;
  await ec.ctx.bus.emit(
    'workflow.approval.requested',
    { runId: ec.run.id, nodeId: ec.node.id, approverIds: notifyIds, title, criteria },
    { audience: [{ users: notifyIds }, { topic: `workflow.run:${ec.run.id}` }] },
  );
  for (const userId of notifyIds) {
    const locale = await ec.ctx.identity.localeOf(userId);
    await ec.ctx.bus.emit(
      'notification',
      {
        notification: {
          id: crypto.randomUUID(),
          kind: 'approval',
          title: renderServerMessage(locale, sm('notify.workflowApprove', { title })),
          body: `${ec.workflowName}${criteria ? `: ${criteria.slice(0, 140)}` : ''}`,
          link,
          createdAt: new Date().toISOString(),
        },
      },
      { audience: { users: [userId] } },
    );
  }

  const chat = ec.ctx.services.optional('chat');
  if (chat) {
    const url = `${ec.ctx.config.baseUrl.replace(/\/$/, '')}${link}`;
    for (const userId of notifyIds) {
      const peer = dmPeer(ec, userId);
      if (!peer) continue;
      try {
        const locale = await ec.ctx.identity.localeOf(userId);
        const text = (m: ServerMessage) => renderServerMessage(locale, m);
        const body = [
          text(sm('notice.workflowApprovalRequest', { title })),
          text(sm('notice.workflowApprovalWorkflow', { name: ec.workflowName })),
          criteria ? `\n${text(sm('notice.workflowApprovalCriteria'))}\n${criteria}` : '',
          required.length ? `\n${text(sm('notice.workflowApprovalArtifacts', { artifacts: required.join(', ') }))}` : '',
          `\n${text(sm('notice.workflowApprovalOpen', { url }))}`,
        ]
          .filter(Boolean)
          .join('\n');
        const { channelId } = await chat.ensureDirectChannel({ orgId: ec.run.orgId, members: [{ kind: 'user', id: userId }, peer] });
        await chat.postMessage({
          channelId,
          author: { kind: 'system' },
          body,
          metadata: { kind: 'workflow_approval', workflowRunId: ec.run.id, workflowNodeId: ec.node.id, approvalId: approval.id },
        });
      } catch (err) {
        ec.ctx.log.warn({ err, userId, runId: ec.run.id }, 'approval DM failed');
      }
    }
  }
  return { status: 'blocked', meta: { approvalId: approval.id } };
};
