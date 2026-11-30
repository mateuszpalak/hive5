import type { Actor, ChannelBoard, Id, KnowledgeDoc, KnowledgeScope, Task, TaskPriority } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, notFound, renderServerMessage, sm } from '../../sdk.ts';
import { systemI18n, type Chat } from './service.ts';
import { suggestTitle } from './transcript.ts';

export interface CreateTaskFromChatInput {
  userId: Id;
  orgId: Id;
  messageId: Id;
  projectId: Id;
  /** PLQ-459 (D36): a board of the project; absent = the channel's default board, else the project's default board */
  boardId?: Id;
  title?: string;
  description?: string;
  includeThread?: boolean;
  priority?: TaskPriority;
  assignee?: Actor | null;
  startWorkflowId?: Id;
}

export interface SaveToKnowledgeInput {
  userId: Id;
  orgId: Id;
  messageId: Id;
  scope: 'org' | 'project' | 'user';
  projectId?: Id;
  title?: string;
  note?: string;
  tags?: string[];
  includeThread?: boolean;
  type?: 'note' | 'prd' | 'adr' | 'acceptance_criteria';
}

/** Message actions: "Create a task from the conversation" and "Save to knowledge". */
export class ChatActions {
  readonly #ctx: ModuleContext;
  readonly #chat: Chat;

  constructor(ctx: ModuleContext, chat: Chat) {
    this.#ctx = ctx;
    this.#chat = chat;
  }

  async #load(userId: Id, orgId: Id, messageId: Id) {
    const message = await this.#chat.getMessage(messageId);
    if (!message || message.deletedAt) throw notFound(sm('messageNotFound'));
    const access = await this.#chat.requireRead(userId, message.channelId);
    if (access.channel.orgId !== orgId) throw notFound(sm('messageNotFound'));
    return { message, access };
  }

  async createTask(input: CreateTaskFromChatInput): Promise<Task> {
    const { message, access } = await this.#load(input.userId, input.orgId, input.messageId);
    const project = await this.#ctx.identity.getProject(input.projectId);
    if (!project || project.orgId !== input.orgId) throw badRequest(sm('unknownProject'));
    if (project.archivedAt) throw badRequest(sm('projectArchived'));
    if (input.assignee?.kind === 'agent' && !(await this.#chat.agentInOrg(input.assignee.id, input.orgId))) throw badRequest(sm('unknownAgent'));
    if (input.assignee?.kind === 'user' && !(await this.#ctx.auth.getOrgRole(input.assignee.id, input.orgId))) throw badRequest(sm('userNotMemberOrganization'));

    const transcript = await this.#chat.getThreadTranscript({ messageId: message.id, includeThread: input.includeThread ?? true });
    const root = transcript.messages[0] ?? message;
    const title = (input.title?.trim() || suggestTitle(root.body)).slice(0, 200);
    const description = input.description?.trim() || '';

    const task = await this.#ctx.services.tasks.createTask(
      {
        orgId: input.orgId,
        projectId: project.id,
        ...(input.boardId ? { boardId: input.boardId } : {}),
        channelId: message.channelId,
        title,
        description,
        ...(input.priority ? { priority: input.priority } : {}),
        ...(input.assignee ? { assignee: input.assignee } : {}),
        ...(input.startWorkflowId ? { startWorkflowId: input.startWorkflowId } : {}),
        source: { kind: 'hive' },
        context: {
          conversation: { channelId: message.channelId, messageId: message.id, threadId: transcript.threadId, transcript: transcript.markdown },
        },
        links: [{ kind: 'message', channelId: message.channelId, messageId: message.id }],
      },
      { kind: 'user', id: input.userId },
    );

    // PLQ-485 (D42): English body, `metadata.i18n` for every reader's language
    const created = sm('notice.taskCreated', { name: await this.#userName(input.userId), number: task.number, title: escapeMd(task.title), taskId: task.id });
    await this.#chat
      .createMessage({
        channelId: message.channelId,
        threadId: transcript.threadId ?? message.id,
        author: { kind: 'system' },
        body: renderServerMessage('en', created),
        metadata: { kind: 'task_created', taskId: task.id, projectId: project.id, actorId: input.userId, i18n: systemI18n(created) },
      })
      .catch((err) => this.#ctx.log.warn({ err }, 'could not post task confirmation'));
    await this.#ctx.audit({
      orgId: input.orgId,
      actor: { kind: 'user', id: input.userId },
      action: 'chat.task.create',
      target: `task:${task.id}`,
      data: { messageId: message.id, channelId: access.channel.id },
    });
    return task;
  }

  async saveToKnowledge(input: SaveToKnowledgeInput): Promise<KnowledgeDoc> {
    const { message, access } = await this.#load(input.userId, input.orgId, input.messageId);
    let scope: KnowledgeScope;
    if (input.scope === 'project') {
      const projectId = input.projectId ?? access.channel.projectId;
      if (!projectId) throw badRequest(sm('chooseProject'));
      const project = await this.#ctx.identity.getProject(projectId);
      if (!project || project.orgId !== input.orgId) throw badRequest(sm('unknownProject'));
      scope = { kind: 'project', orgId: input.orgId, projectId };
    } else if (input.scope === 'user') scope = { kind: 'user', orgId: input.orgId, userId: input.userId };
    else scope = { kind: 'org', orgId: input.orgId };
    const transcript = await this.#chat.getThreadTranscript({ messageId: message.id, includeThread: input.includeThread ?? true });
    const root = transcript.messages[0] ?? message;
    const title = (input.title?.trim() || suggestTitle(root.body)).slice(0, 200);
    const where = access.channel.kind === 'public' || access.channel.kind === 'private' ? `#${access.channel.name}` : 'direct message';
    const link = `/chat/${message.channelId}?${transcript.threadId ? `thread=${transcript.threadId}&` : ''}message=${message.id}`;
    const body = [input.note?.trim() ? `${input.note.trim()}\n` : '', '## Conversation', '', transcript.markdown, '', `_Source: [${where}](${link})_`].filter((x, i) => i > 0 || x).join('\n');
    const tags = [...new Set(['chat', ...(input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean)])].slice(0, 20);

    const doc = await this.#ctx.services.knowledge.write({
      scope,
      type: input.type ?? 'note',
      title,
      body,
      tags,
      author: { kind: 'user', id: input.userId },
    });

    if (scope.kind !== 'user') {
      const saved = sm('notice.knowledgeSaved', { name: await this.#userName(input.userId), title: escapeMd(doc.title), docId: doc.id });
      await this.#chat
        .createMessage({
          channelId: message.channelId,
          threadId: transcript.threadId ?? message.id,
          author: { kind: 'system' },
          body: renderServerMessage('en', saved),
          metadata: { kind: 'knowledge_saved', docId: doc.id, actorId: input.userId, i18n: systemI18n(saved) },
        })
        .catch((err) => this.#ctx.log.warn({ err }, 'could not post knowledge confirmation'));
    }
    return doc;
  }

  async #userName(userId: Id): Promise<string> {
    return (await this.#ctx.identity.getUser(userId))?.name ?? 'Someone';
  }

  /**
   * PLQ-459 (D36): boards for "Create a task from the conversation": the boards of `projectId` (when given)
   * and the channel's default board (when the user can read the channel).
   */
  async taskBoards(input: { userId: Id; orgId: Id; projectId?: Id; channelId?: Id }): Promise<{ boards: { id: Id; name: string; isDefault: boolean }[]; channelBoard: ChannelBoard | null }> {
    const tasks = this.#ctx.services.tasks;
    let boards: { id: Id; name: string; isDefault: boolean }[] = [];
    if (input.projectId) {
      const project = await this.#ctx.identity.getProject(input.projectId);
      if (!project || project.orgId !== input.orgId) throw badRequest(sm('unknownProject'));
      boards = (await tasks.listBoards(project.id)).map((b) => ({ id: b.id, name: b.name, isDefault: b.isDefault }));
    }
    let channelBoard: ChannelBoard | null = null;
    if (input.channelId) {
      const access = await this.#chat.requireRead(input.userId, input.channelId);
      if (access.channel.orgId !== input.orgId) throw notFound(sm('channelNotFound'));
      channelBoard = await tasks.getChannelBoard(input.channelId);
    }
    return { boards, channelBoard };
  }

  /** Agents and workflows that a new task can be handed to (best effort; modules may be missing). */
  async taskOptions(orgId: Id): Promise<{ agents: { id: Id; name: string; slug: string }[]; workflows: { id: Id; name: string }[] }> {
    const agents = (await this.#chat.listAgents(orgId)).map((a) => ({ id: a.id, name: a.name, slug: a.slug }));
    let workflows: { id: Id; name: string }[] = [];
    const svc = this.#ctx.services.optional('workflows');
    if (svc) {
      try {
        workflows = (await svc.listDefinitions(orgId)).map((w) => ({ id: w.id, name: w.name }));
      } catch (err) {
        this.#ctx.log.warn({ err }, 'workflows listing failed');
      }
    }
    return { agents, workflows };
  }
}

function escapeMd(s: string): string {
  return s.replace(/([[\]])/g, '\\$1');
}
