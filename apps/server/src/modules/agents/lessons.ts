import type { Agent, AgentApproval, Id, KnowledgeService } from '@hive/contracts';

/** Where the lesson from a rejection was stored (shown back on the card). */
export type LessonScope = 'agent' | 'personal';

/**
 * A rejection reason becomes a lesson in memory (idea F2), so the agent does not ask for the
 * same thing again. Memory visibility rules of PLQ-414 apply:
 * - the agent's owner rejects → the agent's memory, shared with the team (`team`): the owner
 *   decides how the agent behaves for everyone;
 * - anyone else (the person the agent acted for, an admin) → that person's own memory: it is
 *   injected into the agent's prompt only in runs they start themselves, and never changes the
 *   shared agent for others.
 */
export function lessonScope(agent: Pick<Agent, 'ownerId' | 'authorId'>, rejecterId: Id): LessonScope {
  return (agent.ownerId ?? agent.authorId) === rejecterId ? 'agent' : 'personal';
}

export function lessonContent(input: { agentName: string; approval: Pick<AgentApproval, 'kind' | 'title' | 'tool'>; reason: string }): string {
  const what = input.approval.kind === 'tool' && input.approval.tool ? `${input.approval.title} (narzędzie ${input.approval.tool})` : input.approval.title;
  return [`Lekcja z odmowy dla agenta „${input.agentName}”.`, `Prośba: ${what.slice(0, 500)}`, `Powód odmowy: ${input.reason.trim()}`].join('\n');
}

export async function saveRejectionLesson(
  knowledge: KnowledgeService | undefined,
  input: { approval: AgentApproval; agent: Agent; rejecterId: Id; reason: string },
): Promise<LessonScope | null> {
  const reason = input.reason.trim();
  if (!knowledge || !reason) return null;
  const scope = lessonScope(input.agent, input.rejecterId);
  await knowledge.remember({
    orgId: input.approval.orgId,
    owner: scope === 'agent' ? { kind: 'agent', id: input.agent.id } : { kind: 'user', id: input.rejecterId },
    content: lessonContent({ agentName: input.agent.name, approval: input.approval, reason }),
    tags: ['lekcja', 'odmowa', ...(scope === 'personal' ? [`agent:${input.agent.slug}`] : [])],
    ...(scope === 'agent' ? { visibility: 'team' as const } : {}),
  });
  return scope;
}
