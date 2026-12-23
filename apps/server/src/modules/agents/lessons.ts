import { LESSON_SUGGESTION_TAG, LESSON_TAG, suggestionTags, type Agent, type AgentApproval, type Id, type KnowledgeService } from '@hive/contracts';

export type LessonState = 'shared' | 'suggested';
export type LessonScope = LessonState;

type LessonAgent = Pick<Agent, 'id' | 'orgId' | 'name' | 'ownerId' | 'authorId'>;

export function lessonState(agent: Pick<Agent, 'ownerId' | 'authorId'>, giverId: Id): LessonState {
  return (agent.ownerId ?? agent.authorId) === giverId ? 'shared' : 'suggested';
}

export function isPendingSuggestion(m: { visibility?: string; tags: string[] }): boolean {
  return m.visibility === 'owner' && m.tags.includes(LESSON_SUGGESTION_TAG);
}

export interface RunMemoryInput {
  agent: Pick<Agent, 'id' | 'ownerId' | 'authorId'>;
  orgId: Id;
  actingUserId: Id;
  ownerAuthority: boolean;
  content: string;
  tags: string[];
  projectId: Id | null;
  sourceRunId: Id;
}

export async function saveRunMemory(
  knowledge: Pick<KnowledgeService, 'remember'>,
  input: RunMemoryInput,
  announce: (suggestion: { agentId: Id; giverId: Id | null; content: string }) => Promise<void>,
): Promise<SavedLesson> {
  const ownersOwn = lessonState(input.agent, input.actingUserId) === 'shared';
  const state: LessonState = ownersOwn && input.ownerAuthority ? 'shared' : 'suggested';
  const memory = await knowledge.remember({
    orgId: input.orgId,
    owner: { kind: 'agent', id: input.agent.id },
    content: input.content,
    tags: state === 'suggested' ? suggestionTags(input.tags) : input.tags,
    visibility: state === 'shared' ? 'team' : 'owner',
    projectId: input.projectId,
    sourceRunId: input.sourceRunId,
  });
  if (state === 'suggested') await announce({ agentId: input.agent.id, giverId: ownersOwn ? null : input.actingUserId, content: input.content }).catch(() => undefined);
  return { state, memoryId: memory.id };
}

export interface SavedLesson {
  state: LessonState;
  memoryId: Id;
}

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

export function lessonContent(input: { agentName: string; approval: Pick<AgentApproval, 'kind' | 'title' | 'tool'>; reason: string; privateRun?: boolean }): string {
  const tool = input.approval.kind === 'tool' ? input.approval.tool : null;
  const title = input.privateRun ? (tool ? 'a tool call' : 'a decision') : input.approval.title;
  const what = tool ? `${title} (tool ${tool})` : title;
  return [`Lesson from a refusal for the agent "${input.agentName}".`, `Request: ${what.slice(0, 500)}`, `Refusal reason: ${input.reason.trim()}`].join('\n');
}

export async function saveRejectionLesson(
  knowledge: Pick<KnowledgeService, 'remember'> | undefined,
  input: { approval: AgentApproval; agent: LessonAgent; rejecterId: Id; reason: string; privateRun: boolean; notifyOwner?: (ownerId: Id, content: string) => Promise<void> },
): Promise<LessonState | null> {
  const reason = input.reason.trim();
  if (!reason) return null;
  const saved = await saveLesson(knowledge, {
    agent: input.agent,
    giverId: input.rejecterId,
    content: lessonContent({ agentName: input.agent.name, approval: input.approval, reason, privateRun: input.privateRun }),
    tags: ['odmowa'],
    ...(input.notifyOwner ? { notifyOwner: input.notifyOwner } : {}),
  });
  return saved?.state ?? null;
}
