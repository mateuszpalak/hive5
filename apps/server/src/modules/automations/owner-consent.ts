import { isDeepStrictEqual } from 'node:util';
import { isUuid, type Id, type RunProvenance, type WorkflowsService } from '@hive/contracts';
import { badRequest, forbidden, notifyUsers, sm, type ModuleContext } from '../../sdk.ts';
import type { AutomationsRepo } from './repo.ts';
import type { AutomationActionDef, AutomationDef } from './types.ts';

type AutomationWrites = Parameters<AutomationsRepo['update']>[1];

const DEFINITION_FIELDS = ['ownerId', 'trigger', 'actions', 'projectId', 'dedupeKey', 'runWhere'] as const;

export function changesDefinition(current: AutomationDef, writes: AutomationWrites): boolean {
  return DEFINITION_FIELDS.some((field) => writes[field] !== undefined && !isDeepStrictEqual(writes[field], current[field]));
}

export function writesAllowedFor(actingUserId: Id, current: AutomationDef, writes: AutomationWrites): AutomationWrites {
  if (actingUserId === (writes.ownerId ?? current.ownerId)) return writes;
  if (writes.enabled && !current.enabled) throw forbidden(sm('onlyOwnerTurnsOnAutomation'));
  const { enabled, ...rest } = writes;
  return enabled === false || changesDefinition(current, writes) ? { ...rest, enabled: false } : rest;
}

export function assertCanRunByHand(automation: AutomationDef, actingUserId: Id): void {
  if (!automation.enabled && automation.ownerId !== actingUserId) throw forbidden(sm('onlyOwnerRunsOffAutomation'));
}

export async function askOwnerToTurnOn(ctx: ModuleContext, automation: AutomationDef, actingUserId: Id): Promise<void> {
  const person = (await ctx.identity.getUser(actingUserId))?.name ?? '';
  await notifyUsers(ctx, [automation.ownerId], {
    kind: 'approval',
    title: sm('notify.automationNeedsOwner', { name: automation.name }),
    body: sm('notify.automationNeedsOwnerBody', { person }),
    link: `/automations/${automation.id}`,
    onlyMembersOf: automation.orgId,
  });
}

export function startsWithoutPerson(provenance: RunProvenance): boolean {
  return provenance.kind !== 'user';
}

export async function assertOwnersWorkflow(workflows: Pick<WorkflowsService, 'getDefinition'>, automation: Pick<AutomationDef, 'orgId' | 'ownerId'>, workflowId: Id): Promise<void> {
  const workflow = await workflows.getDefinition(workflowId);
  if (!workflow || workflow.orgId !== automation.orgId) throw badRequest(sm('workflowNotFound'));
  if (workflow.createdBy !== automation.ownerId) throw badRequest(sm('automationWorkflowOfAnotherAuthor'));
}

export async function assertOwnersWorkflows(ctx: ModuleContext, automation: Pick<AutomationDef, 'orgId' | 'ownerId'>, actions: AutomationActionDef[]): Promise<void> {
  const workflows = ctx.services.optional('workflows');
  if (!workflows) return;
  for (const action of actions) {
    const workflowId = action.kind === 'run_workflow' ? action.workflowId : action.kind === 'create_task' ? action.startWorkflowId : undefined;
    if (isUuid(workflowId)) await assertOwnersWorkflow(workflows, automation, workflowId);
  }
}
