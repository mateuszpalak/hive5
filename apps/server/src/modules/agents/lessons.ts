import { LESSON_SUGGESTION_TAG, LESSON_TAG, type Agent, type AgentApproval, type Id, type KnowledgeService } from '@hive/contracts';

/**
 * The ONE place where people's corrections become lessons in an agent's memory — a rejected
 * approval with a reason (idea F2), a 👎 with "What to improve?" (F9), a rejected instruction proposal
 * (F8). Same storage, tags and visibility rules (PLQ-414) for every source:
 *
 * - the agent's **owner** (`ownerId ?? authorId`) → the agent's memory, shared with the team
 *   (`team`, tag `lekcja`): the owner decides how the shared agent behaves for everyone, and every
 *   run uses the lesson at once;
 * - **anyone else** (the acting user, a member, an admin) → the agent's memory as an owner-only
 *   **suggestion** (`owner`, tags `lekcja` + `sugestia`): no run uses it — not even the owner's
 *   (filtered in the prompt assembly, `isPendingSuggestion`) — until the owner accepts it
 *   ("Approve" = share with the team) or drops it. The owner is notified.
 *
 * The giver's private memory is not used: a lesson is about the agent, and its owner keeps control
 * of what the agent learns.
 */

/** `shared`: in the team memory now; `suggested`: waits for the owner */
export type LessonState = 'shared' | 'suggested';
/** @deprecated name kept for callers of the approvals API (same values as `LessonState`) */
export type LessonScope = LessonState;

type LessonAgent = Pick<Agent, 'id' | 'orgId' | 'name' | 'ownerId' | 'authorId'>;

export function lessonState(agent: Pick<Agent, 'ownerId' | 'authorId'>, giverId: Id): LessonState {
  return (agent.ownerId ?? agent.authorId) === giverId ? 'shared' : 'suggested';
}

/** an owner-only lesson suggested by someone else — kept out of every run until the owner shares it */
export function isPendingSuggestion(m: { visibility?: string; tags: string[] }): boolean {
  return m.visibility === 'owner' && m.tags.includes(LESSON_SUGGESTION_TAG);
}

export interface SavedLesson {
  state: LessonState;
  memoryId: Id;
}

/**
 * Store a lesson. `tags` add the source (e.g. `odmowa`); `notifyOwner` is called for a suggestion
 * so the owner knows something waits for them.
 */
export async function saveLesson(
  knowledge: Pick<KnowledgeService, 'remember'> | undefined,
  input: { agent: LessonAgent; giverId: Id; content: string; tags?: string[]; notifyOwner?: (ownerId: Id, content: string) => Promise<void> },
): Promise<SavedLesson | null> {
  const content = input.content.trim();
  if (!knowledge || !content) return null;
  const state = lessonState(input.agent, input.giverId);
  const memory = await knowledge.remember({
    orgId: input.agent.orgId,
    owner: { kind: 'agent', id: input.agent.id },
    content,
    tags: [...new Set([LESSON_TAG, ...(input.tags ?? []), ...(state === 'suggested' ? [LESSON_SUGGESTION_TAG] : [])])],
    visibility: state === 'shared' ? 'team' : 'owner',
  });
  const owner = input.agent.ownerId ?? input.agent.authorId;
  if (state === 'suggested' && owner && input.notifyOwner) await input.notifyOwner(owner, content).catch(() => undefined);
  return { state, memoryId: memory.id };
}

export function lessonContent(input: { agentName: string; approval: Pick<AgentApproval, 'kind' | 'title' | 'tool'>; reason: string }): string {
  const what = input.approval.kind === 'tool' && input.approval.tool ? `${input.approval.title} (tool ${input.approval.tool})` : input.approval.title;
  return [`Lesson from a refusal for the agent "${input.agentName}".`, `Request: ${what.slice(0, 500)}`, `Refusal reason: ${input.reason.trim()}`].join('\n');
}

/** idea F2: the reason of a rejected approval */
export async function saveRejectionLesson(
  knowledge: Pick<KnowledgeService, 'remember'> | undefined,
  input: { approval: AgentApproval; agent: LessonAgent; rejecterId: Id; reason: string; notifyOwner?: (ownerId: Id, content: string) => Promise<void> },
): Promise<LessonState | null> {
  const reason = input.reason.trim();
  if (!reason) return null;
  const saved = await saveLesson(knowledge, {
    agent: input.agent,
    giverId: input.rejecterId,
    content: lessonContent({ agentName: input.agent.name, approval: input.approval, reason }),
    tags: ['odmowa'],
    ...(input.notifyOwner ? { notifyOwner: input.notifyOwner } : {}),
  });
  return saved?.state ?? null;
}
