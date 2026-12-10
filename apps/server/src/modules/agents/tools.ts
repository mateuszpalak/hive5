import { z } from 'zod';
import {
  CHOICE_KEYS,
  MAX_AGENT_STATUS_EXPIRY_MINUTES,
  MAX_AGENT_STATUS_TEXT,
  MAX_CHOICE_EXPIRY_MINUTES,
  MAX_CHOICE_OPTIONS,
  DEFAULT_AGENT_DECISION_TIMEOUT_SECONDS,
  MAX_AGENT_DECISION_TIMEOUT_SECONDS,
  MAX_DECISION_CONTEXT,
  MIN_DECISION_TIMEOUT_SECONDS,
  choicesFallbackText,
  decisionOptionInputSchema,
  decisionOutcome,
  parseDurationSeconds,
  MAX_AGENT_DECISION_CONTEXT_CHARS,
  MAX_AGENT_DECISION_REASON_CHARS,
  type AgentDecision,
  type AgentDecisionInput,
  type AgentDecisionOption,
  type AgentDecisionSource,
  type AgentStatusLine,
  type Decision,
  type DecisionMode,
  type MessageChoices,
  type OpenQuestion,
} from '@hive/contracts';
import type { Actor, AgentRunContext, Id, KnowledgeDoc, KnowledgeScope, KnowledgeSearchInput, KnowledgeWriteInput, TaskPriority, UpdateTaskInput } from '@hive/contracts';
import { defineTool, type ToolDefinition, type ToolResult } from '@hive/plugin-sdk';
import type { ServiceRegistry } from '../../sdk.ts';
import type { ApprovalOutcome } from './approvals.ts';
import { FULL_CAPABILITIES, type RunCapabilities } from './policy.ts';
import { channelInProject, channelOutsideProject, createOutsideProject, taskOutsideProject, type RunProjectRef } from './tool-project.ts';
import type { AgentDetails } from './types.ts';

/**
 * Hive5 tools given to every agent run (served in-process as the "hive" MCP server by the provider).
 * Other modules are reached lazily through ctx.services; a missing module yields a tool error
 * instead of failing the run.
 */

export interface HiveToolsContext {
  services: ServiceRegistry;
  agent: Pick<AgentDetails, 'id' | 'name' | 'orgId' | 'knowledgeScope'>;
  orgId: Id;
  actingUserId: Id;
  runId: Id;
  context: AgentRunContext;
  requestApproval(input: { title: string; detail: string }): Promise<ApprovalOutcome>;
  /** v3 (PLAN §15.1 p.3b): what the run's provenance allows (default: everything, v2) */
  capabilities?: RunCapabilities;
  /** F11 `set_status`: store the agent's status line for this run (absent = tool unavailable) */
  setStatusLine?(input: { emoji: string | null; text: string; expiresAt: string | null }): Promise<AgentStatusLine | null>;
  /**
   * U5 `list_open_questions`: questions agents asked a person (`person`: user id, e-mail or name;
   * absent = the person the run works for), filtered to what the acting user may read.
   */
  listOpenQuestions?(person: string | null): Promise<{ person: { id: Id; name: string } | null; questions: OpenQuestion[] }>;
  /**
   * PLQ-561 (D57): the run's decision mode (default `ask`). In `decide_and_report`
   * `request_decision` and `ask_choices` don't wait: the agent's recommended option is recorded
   * (`recordDecision`) and returned at once; an `irreversible` choice still waits for a person.
   */
  decisionMode?: DecisionMode;
  /** PLQ-561: record an agent decision of this run (absent: the mode is unavailable, the tools ask) */
  recordDecision?(decision: AgentDecisionInput): Promise<AgentDecision>;
  /**
   * PLQ-614 (D66 e2): the run's project (`agent_runs.project_id`); the task tools and
   * `post_message` stay inside it. Absent or null: the run has no project, no boundary.
   */
  runProject?(): Promise<RunProjectRef | null>;
  /** PLQ-641 (D86): optional modules turned off in the run's org; their tools are not given */
  modulesOff?: readonly string[];
}

/** PLQ-641 (D86): tools that belong to an optional module (left out while it is off in the org) */
// PLQ-640: while `knowledge` is off the run gets no knowledge base or code index tools; memory
// (`remember` / `recall`) is the agent's, not the knowledge base, and stays (D10, D16)
const TOOL_MODULE: Readonly<Record<string, string>> = {
  workflow_gate_decide: 'workflows',
  search_knowledge: 'knowledge',
  read_knowledge: 'knowledge',
  write_knowledge: 'knowledge',
  search_code: 'knowledge',
  read_code: 'knowledge',
};

/** PLQ-561 (D57): what the agent hands over when it decides on its own (agent output: bounded data) */
interface DecideInput {
  source: AgentDecisionSource;
  question: string;
  options: readonly { label: string; description?: string | undefined; recommended?: boolean | undefined }[];
  reason: string | undefined;
  context?: string | undefined;
}

const DECIDE_RULES =
  'In this run you decide on your own ("Decide and report"): give 2-6 options, mark exactly one as recommended, and give a reason. The recommended option is recorded, returned at once and reported to people, who may change it later; continue the work with it. If the choice cannot be undone (deleting data, sending something outside, spending money), set impact "irreversible": then the question waits for a person as usual.';

/** Check and record an agent decision; the tool result the agent gets (the chosen option) or an error to fix the call. */
async function decideAndReport(record: (d: AgentDecisionInput) => Promise<AgentDecision>, input: DecideInput): Promise<ToolResult> {
  const { options } = input;
  const recommended = options.flatMap((o, i) => (o.recommended ? [i] : []));
  const reason = input.reason?.trim() ?? '';
  const missing = [
    options.length < 2 ? 'give 2-6 options' : '',
    recommended.length !== 1 ? 'mark exactly one option as recommended' : '',
    !reason ? 'give a reason for the recommended option' : '',
  ].filter(Boolean);
  if (missing.length)
    return fail(`In "Decide and report" mode you decide on your own: ${missing.join(', ')}, then call again. If the choice cannot be undone, set impact "irreversible" to wait for a person instead.`);
  const keyed: AgentDecisionOption[] = options.map((o, i) => ({
    key: CHOICE_KEYS[i]!,
    label: o.label,
    ...(o.description ? { description: o.description } : {}),
    ...(i === recommended[0] ? { recommended: true } : {}),
  }));
  const chosen = keyed[recommended[0]!]!;
  let decision: AgentDecision;
  try {
    decision = await record({
      source: input.source,
      question: input.question,
      options: keyed,
      chosenKey: chosen.key,
      reason: reason.slice(0, MAX_AGENT_DECISION_REASON_CHARS),
      impact: 'reversible',
      ...(input.context?.trim() ? { context: input.context.slice(0, MAX_AGENT_DECISION_CONTEXT_CHARS) } : {}),
    });
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
  return ok({
    status: 'decided',
    decided_by: 'agent',
    decision_id: decision.id,
    key: chosen.key,
    choice: chosen.label,
    reason: decision.reason,
    note: 'Your recommended option is recorded and reported to the people you work for; they may change it later, and then you get a new turn with their choice. Continue the work with this option now, without waiting or ending the turn.',
  });
}

const KNOWLEDGE_OFF = 'The knowledge base is turned off in this organization.';

const NO_AGENT_MEMORY = 'This run has no access to the agent memory or its private knowledge; it was started by a webhook, an event or someone other than the agent owner.';
const NO_PERSONAL_MEMORY = 'This run has no access to the personal memory or private knowledge of the person whose account it runs on; it was started by a webhook, an event or someone else.';

const KNOWLEDGE_TYPES = ['note', 'prd', 'adr', 'acceptance_criteria', 'guideline', 'artifact'] as const;
const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const satisfies readonly TaskPriority[];
/** a repository reference that is an id (PLQ-454): it names its own project */
const UUID_REF = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ok = (value: unknown): ToolResult => ({ content: JSON.parse(JSON.stringify(value ?? null)) as never });
const fail = (message: string): ToolResult => ({ content: message, isError: true });

function unavailable(name: string): ToolResult {
  return fail(`The module "${name}" is not available on this Hive5 server.`);
}

function docSummary(doc: KnowledgeDoc) {
  return { id: doc.id, title: doc.title, type: doc.type, scope: doc.scope.kind, tags: doc.tags, version: doc.version, updatedAt: doc.updatedAt };
}

/** Can this agent (acting for the user) read the document? Used when knowledge has no access-checked read. */
export function canAgentRead(doc: KnowledgeDoc, orgId: Id, agentId: Id, actingUserId: Id): boolean {
  if (doc.scope.orgId !== orgId) return false;
  if (doc.scope.kind === 'user') return doc.scope.userId === actingUserId;
  if (doc.scope.kind === 'agent') return doc.scope.agentId === agentId;
  return true;
}

/**
 * PLQ-610: is the run in a private conversation (DM / group DM)? When the channel cannot be
 * checked (no chat module, channel gone) it counts as private: an agent memory then waits for the
 * person instead of reaching the team (safe default).
 */
async function isPrivateConversation(c: HiveToolsContext): Promise<boolean> {
  const channelId = c.context.channelId;
  if (!channelId) return false;
  const chat = c.services.optional('chat');
  const channel = chat ? await chat.getChannel(channelId).catch(() => null) : null;
  return !channel || channel.kind === 'dm' || channel.kind === 'group_dm';
}

export function buildHiveTools(c: HiveToolsContext): ToolDefinition[] {
  const agentActor: Actor = { kind: 'agent', id: c.agent.id };
  const caps = c.capabilities ?? FULL_CAPABILITIES;
  /** knowledge scopes the run may touch */
  // the `agent` knowledge scope stays owner-only (PLQ-414): it was never shared with callers
  const allowedScopes = (['org', 'project', 'user', 'agent'] as const).filter((k) => (k === 'user' ? caps.personalMemory : k === 'agent' ? caps.agentPrivateMemory : true));
  const scopeRefusal = (kind: 'org' | 'project' | 'user' | 'agent'): string | null =>
    kind === 'user' && !caps.personalMemory ? NO_PERSONAL_MEMORY : kind === 'agent' && !caps.agentPrivateMemory ? NO_AGENT_MEMORY : null;
  /** remember / recall about=agent: the shared agent memory (PLQ-414) */
  const memoryRefusal = (about: 'user' | 'agent'): string | null => (about === 'user' && !caps.personalMemory ? NO_PERSONAL_MEMORY : about === 'agent' && !caps.agentMemory ? NO_AGENT_MEMORY : null);
  const docAllowed = (doc: KnowledgeDoc): boolean => scopeRefusal(doc.scope.kind as 'org') === null;
  const defaultProjectId = c.context.projectId ?? (c.agent.knowledgeScope.kind === 'project' ? c.agent.knowledgeScope.projectId : undefined);
  /** PLQ-640 (D86): a module switch may change during a run: the tool re-checks it when called */
  const moduleOff = async (id: string): Promise<boolean> =>
    (
      await c.services
        .optional('modules')
        ?.offIds(c.orgId)
        .catch((): string[] => [])
    )?.includes(id) ?? false;
  /** PLQ-614: the project the run works in (null = none: the task and chat tools are not limited) */
  const runProject = async (): Promise<RunProjectRef | null> => (c.runProject ? await c.runProject() : null);

  const scopeFor = (kind: 'org' | 'project' | 'user' | 'agent', projectId?: Id): KnowledgeScope | string => {
    switch (kind) {
      case 'org':
        return { kind: 'org', orgId: c.orgId };
      case 'project': {
        const pid = projectId ?? defaultProjectId;
        return pid ? { kind: 'project', orgId: c.orgId, projectId: pid } : 'No project; give projectId or choose the org scope.';
      }
      case 'user':
        return { kind: 'user', orgId: c.orgId, userId: c.actingUserId };
      case 'agent':
        return { kind: 'agent', orgId: c.orgId, agentId: c.agent.id };
    }
  };

  // PLQ-561 (D57): in "Decide and report" the agent's own questions decide instead of waiting
  const recordDecision = c.recordDecision;
  const decide = c.decisionMode === 'decide_and_report' && Boolean(recordDecision);
  const decideFields = decide
    ? {
        reason: z.string().max(MAX_AGENT_DECISION_REASON_CHARS).optional().describe('why the recommended option (required unless impact is "irreversible"); shown to people as your reasoning'),
        impact: z.enum(['reversible', 'irreversible']).default('reversible').describe('"irreversible" when the choice cannot be undone: then a person decides and the call waits as usual'),
      }
    : {};
  const isIrreversible = (input: object): boolean => (input as { impact?: unknown }).impact === 'irreversible';
  const reasonOf = (input: object): string | undefined => {
    const r = (input as { reason?: unknown }).reason;
    return typeof r === 'string' ? r : undefined;
  };

  const tools: ToolDefinition[] = [
    defineTool({
      name: 'search_knowledge',
      description:
        'Search the organization knowledge base (notes, PRDs, ADRs, acceptance criteria, rules). Hybrid search by default: keywords + meaning (when the organization has semantic search turned on). Returns titles, snippets, document ids and relevance.',
      readOnly: true,
      inputSchema: z.object({
        query: z.string().min(1).describe('the query: keywords or a description of what you look for, in your own words'),
        mode: z.enum(['hybrid', 'fulltext', 'semantic']).optional().describe('mode: hybrid (default), fulltext = keywords only, semantic = meaning only'),
        scopes: z
          .array(z.enum(['org', 'project', 'user', 'agent']))
          .optional()
          .describe('knowledge scopes (by default all available ones)'),
        projectId: z.string().uuid().optional(),
        types: z.array(z.enum(KNOWLEDGE_TYPES)).optional(),
        limit: z.number().int().min(1).max(20).default(8),
      }),
      handler: async (input) => {
        const knowledge = c.services.optional('knowledge');
        if (!knowledge) return unavailable('knowledge');
        if (await moduleOff('knowledge')) return fail(KNOWLEDGE_OFF);
        const projectId = input.projectId ?? defaultProjectId;
        const restricted = allowedScopes.length < 4;
        const scopes = input.scopes ? input.scopes.filter((k) => (allowedScopes as readonly string[]).includes(k)) : restricted ? [...allowedScopes] : undefined;
        if (scopes && scopes.length === 0) return fail(scopeRefusal(input.scopes![0]!) ?? NO_AGENT_MEMORY);
        const search: KnowledgeSearchInput & { actingUserId?: Id } = {
          orgId: c.orgId,
          query: input.query,
          viewer: agentActor,
          actingUserId: c.actingUserId,
          limit: input.limit,
          ...(scopes ? { scopes } : {}),
          ...(projectId ? { projectId } : {}),
          ...(input.types ? { types: [...input.types] } : {}),
          ...(input.mode ? { mode: input.mode } : {}),
        };
        const hits = (await knowledge.search(search)).filter((h) => docAllowed(h.doc));
        return ok({
          results: hits.map((h) => ({
            ...docSummary(h.doc),
            snippet: h.snippet,
            ...(typeof h.score === 'number' ? { score: Math.round(h.score * 1000) / 1000 } : {}),
            ...(h.matchedBy?.length ? { matchedBy: h.matchedBy } : {}),
          })),
        });
      },
    }),
    defineTool({
      name: 'read_knowledge',
      description: 'Read the full content of a knowledge document by id (from search_knowledge).',
      readOnly: true,
      inputSchema: z.object({ id: z.string().uuid() }),
      handler: async ({ id }) => {
        const k = c.services.optional('knowledge');
        if (!k) return unavailable('knowledge');
        if (await moduleOff('knowledge')) return fail(KNOWLEDGE_OFF);
        const doc = await k.readDoc({ docId: id, viewer: agentActor, actingUserId: c.actingUserId });
        if (!doc || !canAgentRead(doc, c.orgId, c.agent.id, c.actingUserId)) return fail('Document not found or no access.');
        if (!docAllowed(doc)) return fail(scopeRefusal(doc.scope.kind as 'org') ?? 'No access.');
        return ok({ ...docSummary(doc), body: doc.body, links: doc.links });
      },
    }),
    defineTool({
      name: 'search_code',
      description:
        'Search the code of the project repositories (only repositories with code indexing turned on in Knowledge → Code; a project can have several repositories). Matches identifiers (also camelCase/snake_case parts), paths and comments; the hybrid mode adds meaning matching. Returns the path, line range, symbol and snippet; read_code gives more lines.',
      readOnly: true,
      inputSchema: z.object({
        query: z.string().min(1).describe('an identifier, a phrase or a question about the code'),
        projectId: z.string().uuid().optional().describe('by default the project of the current task/agent'),
        repo: z.string().max(200).optional().describe('only this project repository: slug from the repository map, owner/name from GitHub or id; by default all indexed repositories of the project'),
        language: z.string().max(40).optional().describe('np. ts, tsx, python, go, rust, markdown, sql'),
        path: z.string().max(300).optional().describe('only files under this path, e.g. "apps/server/"'),
        mode: z.enum(['hybrid', 'fulltext', 'semantic']).optional(),
        limit: z.number().int().min(1).max(20).default(8),
      }),
      handler: async (input) => {
        const knowledge = c.services.optional('knowledge');
        if (!knowledge?.searchCode) return unavailable('knowledge');
        if (await moduleOff('knowledge')) return fail(KNOWLEDGE_OFF);
        // a repository id names its project itself; slugs and GitHub names are read in the current project
        const projectId = input.projectId ?? (input.repo && UUID_REF.test(input.repo) ? undefined : defaultProjectId);
        let res;
        try {
          res = await knowledge.searchCode({
            orgId: c.orgId,
            query: input.query,
            viewer: agentActor,
            actingUserId: c.actingUserId,
            limit: input.limit,
            ...(projectId ? { projectId } : {}),
            ...(input.repo ? { repo: input.repo } : {}),
            ...(input.language ? { language: input.language } : {}),
            ...(input.path ? { pathPrefix: input.path } : {}),
            ...(input.mode ? { mode: input.mode } : {}),
          });
        } catch (err) {
          return fail(err instanceof Error ? err.message : 'Could not search the code.');
        }
        return ok({
          results: res.hits.map((h) => ({
            projectId: h.projectId,
            ...(h.repoSlug ? { repo: h.repoSlug } : {}),
            path: h.path,
            lines: `${h.startLine}-${h.endLine}`,
            symbol: h.symbol,
            language: h.language,
            snippet: h.snippet,
            ...(typeof h.score === 'number' ? { score: Math.round(h.score * 1000) / 1000 } : {}),
            ...(h.url ? { url: h.url } : {}),
          })),
          ...(res.hits.length === 0 ? { note: 'No results; the code of this project may not be indexed (Knowledge → Code).' } : {}),
        });
      },
    }),
    defineTool({
      name: 'read_code',
      description:
        'Read lines of an indexed file from a project repository (the state of the indexed commit; max 400 lines). Take projectId, repo and path from search_code. Without repo the main project repository is searched first.',
      readOnly: true,
      inputSchema: z.object({
        projectId: z.string().uuid().optional().describe('by default the project of the current task/agent'),
        repo: z.string().max(200).optional().describe('repository slug from search_code, owner/name from GitHub or id'),
        path: z.string().min(1).max(1000),
        startLine: z.number().int().min(1).optional(),
        endLine: z.number().int().min(1).optional(),
      }),
      handler: async (input) => {
        const knowledge = c.services.optional('knowledge');
        if (!knowledge?.readCode) return unavailable('knowledge');
        if (await moduleOff('knowledge')) return fail(KNOWLEDGE_OFF);
        const projectId = input.projectId ?? (input.repo && UUID_REF.test(input.repo) ? undefined : defaultProjectId);
        if (!projectId && !input.repo) return fail('Give projectId or the file repo (from search_code).');
        let file;
        try {
          file = await knowledge.readCode({
            orgId: c.orgId,
            viewer: agentActor,
            actingUserId: c.actingUserId,
            ...(projectId ? { projectId } : {}),
            ...(input.repo ? { repo: input.repo } : {}),
            path: input.path,
            ...(input.startLine ? { startLine: input.startLine } : {}),
            ...(input.endLine ? { endLine: input.endLine } : {}),
          });
        } catch (err) {
          return fail(err instanceof Error ? err.message : 'Could not read the file.');
        }
        if (!file) return fail('The file is not in the code index of this project.');
        return ok(file);
      },
    }),
    defineTool({
      name: 'write_knowledge',
      description: 'Save or update a document in the knowledge base (give id to update). Use it for decisions, requirements, agreements and work artifacts.',
      inputSchema: z.object({
        id: z.string().uuid().optional(),
        title: z.string().min(1).max(300),
        body: z.string().min(1).max(200_000).describe('content in markdown'),
        type: z.enum(KNOWLEDGE_TYPES).default('note'),
        scope: z.enum(['org', 'project', 'user', 'agent']).default('project'),
        projectId: z.string().uuid().optional(),
        tags: z.array(z.string().max(40)).max(20).default([]),
      }),
      handler: async (input) => {
        const knowledge = c.services.optional('knowledge');
        if (!knowledge) return unavailable('knowledge');
        if (await moduleOff('knowledge')) return fail(KNOWLEDGE_OFF);
        const refused = scopeRefusal(input.scope);
        if (refused) return fail(refused);
        let scope = scopeFor(input.scope, input.projectId);
        if (typeof scope === 'string') {
          if (input.scope !== 'project') return fail(scope);
          scope = { kind: 'org', orgId: c.orgId };
        }
        const write: KnowledgeWriteInput & { actingUserId?: Id } = {
          scope,
          type: input.type,
          title: input.title,
          body: input.body,
          tags: input.tags,
          author: agentActor,
          actingUserId: c.actingUserId,
          ...(input.id ? { id: input.id } : {}),
        };
        const doc = await knowledge.write(write);
        return ok({ saved: docSummary(doc) });
      },
    }),
    defineTool({
      name: 'remember',
      description:
        'Remember a lasting fact: about the user you act for (about=user, e.g. preferences), or your own conclusion for the future (about=agent: the shared agent memory, visible to the whole team that talks to you). In a private conversation (DM / group DM) an about=agent memory is only a suggestion: the person you talk to decides whether the team sees it, keeps it personal or drops it.',
      // internal memory only: no external side effects, so it never needs an approval
      readOnly: true,
      inputSchema: z.object({
        content: z.string().min(1).max(4000),
        about: z.enum(['user', 'agent']).default('user'),
        tags: z.array(z.string().max(40)).max(10).default([]),
      }),
      handler: async (input) => {
        const knowledge = c.services.optional('knowledge');
        if (!knowledge) return unavailable('knowledge');
        const refused = memoryRefusal(input.about);
        if (refused) return fail(refused);
        const owner = input.about === 'user' ? { kind: 'user' as const, id: c.actingUserId } : { kind: 'agent' as const, id: c.agent.id };
        // PLQ-610 (D66, amends D10): from a private conversation the shared memory waits for the person who asked
        const pending = owner.kind === 'agent' && (await isPrivateConversation(c));
        const item = await knowledge.remember({
          orgId: c.orgId,
          owner,
          content: input.content,
          tags: input.tags,
          projectId: c.context.projectId ?? null,
          sourceRunId: c.runId,
          ...(pending ? { pendingFor: c.actingUserId } : {}),
        });
        if (pending)
          return ok({
            remembered: { id: item.id, about: input.about, status: 'waiting_for_person' },
            note: 'This conversation is private, so the memory is not shared yet: the person you talk to decides on your profile, under Memory ("Save for the team", "Keep personal" or "Discard"). Tell them briefly. Until then no run uses it.',
          });
        return ok({ remembered: { id: item.id, about: input.about } });
      },
    }),
    defineTool({
      name: 'recall',
      description: 'Recall remembered facts about the user and/or your own conclusions (optionally filtered by a query). Memories from the current project come first.',
      readOnly: true,
      inputSchema: z.object({
        query: z.string().max(500).optional(),
        about: z.enum(['user', 'agent', 'both']).default('both'),
        limit: z.number().int().min(1).max(50).default(15),
      }),
      handler: async (input) => {
        const knowledge = c.services.optional('knowledge');
        if (!knowledge) return unavailable('knowledge');
        const owners: { kind: 'user' | 'agent'; id: Id }[] = [];
        if (input.about !== 'agent' && caps.personalMemory) owners.push({ kind: 'user', id: c.actingUserId });
        if (input.about !== 'user' && caps.agentMemory) owners.push({ kind: 'agent', id: c.agent.id });
        if (owners.length === 0) return fail(input.about === 'agent' ? NO_AGENT_MEMORY : NO_PERSONAL_MEMORY);
        // someone other than the owner reads only the memories shared with the team (PLQ-414)
        const sharedOnly = !caps.agentPrivateMemory;
        const items = (
          await Promise.all(
            owners.map((owner) =>
              knowledge.recall({
                orgId: c.orgId,
                owner,
                limit: input.limit,
                ...(input.query ? { query: input.query } : {}),
                ...(owner.kind === 'agent' && sharedOnly ? { sharedOnly } : {}),
                // PLQ-610: the current project ranks first (no filter)
                ...(defaultProjectId ? { projectId: defaultProjectId } : {}),
              }),
            ),
          )
        ).flat();
        return ok({ memories: items.map((m) => ({ id: m.id, about: m.owner.kind, content: m.content, tags: m.tags, createdAt: m.createdAt, ...(m.projectId ? { projectId: m.projectId } : {}) })) });
      },
    }),
    defineTool({
      name: 'get_task',
      description: 'Get a task from the board (title, description, status, assignee, context).',
      readOnly: true,
      inputSchema: z.object({ taskId: z.string().uuid() }),
      handler: async ({ taskId }) => {
        const tasks = c.services.optional('tasks');
        if (!tasks) return unavailable('tasks');
        const task = await tasks.getTask(taskId);
        if (!task || task.orgId !== c.orgId) return fail('Task not found.');
        const project = await runProject();
        if (project && task.projectId !== project.id) return fail(taskOutsideProject(project));
        return ok({ task });
      },
    }),
    defineTool({
      name: 'create_task',
      description: 'Create a task on the project kanban board.',
      inputSchema: z.object({
        title: z.string().min(1).max(300),
        description: z.string().max(50_000).default(''),
        projectId: z.string().uuid().optional().describe('by default the project of the current request; a run in a project creates tasks only there'),
        status: z.string().max(40).optional(),
        priority: z.enum(PRIORITIES).default('none'),
        labels: z.array(z.string().max(40)).max(20).default([]),
        assignToMe: z.boolean().default(false).describe('assign the task to yourself (the agent)'),
      }),
      handler: async (input) => {
        const tasks = c.services.optional('tasks');
        if (!tasks) return unavailable('tasks');
        const project = await runProject();
        if (project && input.projectId && input.projectId !== project.id) return fail(createOutsideProject(project));
        const projectId = input.projectId ?? project?.id ?? defaultProjectId;
        if (!projectId) return fail('No project; give projectId.');
        const task = await tasks.createTask(
          {
            orgId: c.orgId,
            projectId,
            // PLQ-459 (D36): a task an agent creates while answering in a channel lands on the channel's default board
            ...(c.context.channelId ? { channelId: c.context.channelId } : {}),
            title: input.title,
            description: input.description,
            priority: input.priority,
            labels: input.labels,
            ...(input.status ? { status: input.status } : {}),
            ...(input.assignToMe ? { assignee: agentActor } : {}),
            context: { createdByAgentRun: c.runId, ...(c.context.taskId ? { parentTaskId: c.context.taskId } : {}) },
          },
          agentActor,
        );
        return ok({ task: { id: task.id, number: task.number, title: task.title, status: task.status } });
      },
    }),
    defineTool({
      name: 'update_task',
      description: 'Update a task: status (e.g. in_progress, in_review, done), title, description, priority, labels or assignee.',
      inputSchema: z.object({
        taskId: z.string().uuid().optional().describe('by default the task of the current request'),
        title: z.string().min(1).max(300).optional(),
        description: z.string().max(50_000).optional(),
        status: z.string().max(40).optional(),
        priority: z.enum(PRIORITIES).optional(),
        labels: z.array(z.string().max(40)).max(20).optional(),
        assignee: z.enum(['me', 'acting_user', 'nobody']).optional().describe('me = this agent, acting_user = the person you act for'),
      }),
      handler: async (input) => {
        const tasks = c.services.optional('tasks');
        if (!tasks) return unavailable('tasks');
        const taskId = input.taskId ?? c.context.taskId;
        if (!taskId) return fail('Give taskId.');
        const existing = await tasks.getTask(taskId);
        if (!existing || existing.orgId !== c.orgId) return fail('Task not found.');
        const project = await runProject();
        if (project && existing.projectId !== project.id) return fail(taskOutsideProject(project));
        const patch: UpdateTaskInput = {};
        if (input.title !== undefined) patch.title = input.title;
        if (input.description !== undefined) patch.description = input.description;
        if (input.status !== undefined) patch.status = input.status;
        if (input.priority !== undefined) patch.priority = input.priority;
        if (input.labels !== undefined) patch.labels = input.labels;
        if (input.assignee) patch.assignee = input.assignee === 'me' ? agentActor : input.assignee === 'acting_user' ? { kind: 'user', id: c.actingUserId } : null;
        if (Object.keys(patch).length === 0) return fail('Nothing to change.');
        const task = await tasks.updateTask(taskId, patch, agentActor);
        return ok({ task: { id: task.id, number: task.number, title: task.title, status: task.status, priority: task.priority } });
      },
    }),
    defineTool({
      name: 'post_message',
      description:
        'Send a message in the team chat (by default to the conversation the request comes from). Markdown, @mentions. A run in a project writes only in its own conversation, in channels of that project and in channels without a project.',
      inputSchema: z.object({
        body: z.string().min(1).max(40_000),
        channelId: z.string().uuid().optional(),
        threadId: z.string().uuid().optional().describe('id of the thread root message'),
      }),
      handler: async (input) => {
        const chat = c.services.optional('chat');
        if (!chat) return unavailable('chat');
        const channelId = input.channelId ?? c.context.channelId;
        if (!channelId) return fail('No channel; give channelId.');
        // PLAN §15.1 p.3b: without the owner's authority only this conversation and public channels
        if (!caps.postAnywhere && channelId !== c.context.channelId) {
          const channel = await chat.getChannel(channelId).catch(() => null);
          if (!channel || channel.kind !== 'public' || channel.orgId !== c.orgId) {
            return fail('This run can write only in the conversation the request comes from and in public channels; it was started by a webhook, an event or someone other than the owner.');
          }
        }
        // PLQ-614 (D66 e2): a project run writes only in its own conversation and in channels of its project or without one
        if (channelId !== c.context.channelId) {
          const project = await runProject();
          if (project) {
            const channel = await chat.getChannel(channelId).catch(() => null);
            if (!channel || channel.orgId !== c.orgId) return fail('Channel not found.');
            if (!channelInProject(channel.projectId, project)) return fail(channelOutsideProject(project));
          }
        }
        const threadId = input.threadId ?? (input.channelId ? undefined : c.context.threadId);
        // PLQ-407: replying into the conversation of the run keeps its DM tab
        const conversationId = !input.channelId || input.channelId === c.context.channelId ? c.context['conversationId'] : undefined;
        const message = await chat.postMessage({
          channelId,
          author: agentActor,
          body: input.body,
          // the agent may only post where the person it works for may post
          orgId: c.orgId,
          onBehalfOf: c.actingUserId,
          ...(threadId ? { threadId } : {}),
          ...(typeof conversationId === 'string' ? { conversationId } : {}),
          metadata: { agentRunId: c.runId },
        });
        return ok({ posted: { id: message.id, channelId: message.channelId, threadId: message.threadId } });
      },
    }),
    defineTool({
      name: 'request_approval',
      description: 'Ask a person (the person you act for) for approval, a decision or information and wait for the answer. Use it before risky steps or when you need a decision.',
      // asking is not a side effect; it must never itself require an approval
      readOnly: true,
      inputSchema: z.object({
        title: z.string().min(1).max(300).describe('a short question / what should be approved'),
        detail: z.string().max(20_000).default('').describe('details, plan, criteria (markdown)'),
      }),
      handler: async (input) => {
        const outcome = await c.requestApproval({ title: input.title, detail: input.detail });
        if (outcome.status === 'cancelled') return fail('The approval request was cancelled.');
        return ok({ decision: outcome.approved ? 'approved' : 'rejected', comment: outcome.comment ?? '' });
      },
    }),
    defineTool({
      name: 'propose_instructions_change',
      description:
        'Propose a change to your own instructions (e.g. after a correction from a person or when you see a missing rule). Give the FULL new text of the instructions and a short rationale. Nothing changes right away: the agent owner sees the differences and accepts, edits or rejects the proposal. A new proposal replaces an earlier one that is not decided yet.',
      // only a proposal: a person decides; never needs a tool approval itself
      readOnly: true,
      inputSchema: z.object({
        instructions: z.string().min(1).max(50_000).describe('the full new text of the instructions (markdown); keep what should stay unchanged'),
        rationale: z.string().min(1).max(4000).describe('why this change: what went wrong or what is missing (1-3 sentences)'),
      }),
      handler: async (input) => {
        const agents = c.services.optional('agents');
        if (!agents?.proposeInstructionsChange) return unavailable('agents');
        try {
          const r = await agents.proposeInstructionsChange({ agentId: c.agent.id, runId: c.runId, actingUserId: c.actingUserId, instructions: input.instructions, rationale: input.rationale });
          return ok({
            proposalId: r.proposalId,
            status: 'pending',
            note: `The proposal is waiting for the decision of ${r.ownerName ? `the owner (${r.ownerName})` : 'the agent owner'}. Until then the current instructions apply.`,
          });
        } catch (err) {
          return fail(err instanceof Error ? err.message : String(err));
        }
      },
    }),
    defineTool({
      name: 'ask_choices',
      description: decide
        ? `Choose between a few clear options (2-6, letters A-F) and keep working. ${DECIDE_RULES} Only with impact "irreversible" a choice card goes to the person in this conversation and you end the turn as usual.`
        : 'Ask the person in this conversation a question with ready answers (a choice card A-F, max 6 options, optionally "Other answer…"). Use it when you need a decision between a few clear options, instead of a numbered list in the text. After the call end the turn and do not repeat the options in the reply: the choice comes as an ordinary message from that person and starts you again.',
      // asking is not a side effect; it must never itself require an approval
      readOnly: true,
      inputSchema: z.object({
        question: z.string().min(1).max(500).describe('the question, briefly'),
        options: z
          .array(
            z.object({
              label: z.string().min(1).max(120).describe('a short label'),
              description: z.string().max(300).optional().describe('one sentence of explanation'),
              ...(decide ? { recommended: z.boolean().optional().describe('your recommendation: exactly one option') } : {}),
            }),
          )
          .min(2)
          .max(MAX_CHOICE_OPTIONS)
          .describe('2-6 options; they get the letters A-F in this order'),
        allowOther: z.boolean().default(true).describe('allow answering in your own words'),
        multiple: z.boolean().default(false).describe('several options can be chosen'),
        answerBy: z.enum(['requester', 'anyone']).default('requester').describe('requester: the person you work for answers; anyone: anyone who can write in the conversation'),
        expiresInMinutes: z.number().int().min(1).max(MAX_CHOICE_EXPIRY_MINUTES).optional().describe('after this time the card stops accepting answers'),
        ...decideFields,
      }),
      handler: async (input) => {
        if (decide && recordDecision && !isIrreversible(input)) {
          const options = input.options as { label: string; description?: string; recommended?: boolean }[];
          return decideAndReport(recordDecision, { source: 'ask_choices', question: input.question, options, reason: reasonOf(input) });
        }
        const chat = c.services.optional('chat');
        if (!chat) return unavailable('chat');
        const channelId = c.context.channelId;
        if (!channelId) return fail('A choice card works only in a chat conversation, and this run does not come from a conversation. Ask the question in your reply.');
        const choices: MessageChoices = {
          question: input.question,
          options: input.options.map((o, i) => ({ key: CHOICE_KEYS[i]!, label: o.label, ...(o.description ? { description: o.description } : {}) })),
          allowOther: input.allowOther,
          multiple: input.multiple,
          agentId: c.agent.id,
          addressedTo: input.answerBy === 'anyone' ? null : c.actingUserId,
          expiresAt: input.expiresInMinutes ? new Date(Date.now() + input.expiresInMinutes * 60_000).toISOString() : null,
        };
        const conversationId = c.context['conversationId'];
        const message = await chat.postMessage({
          channelId,
          author: agentActor,
          body: choicesFallbackText(choices.question, choices.options, choices.allowOther),
          orgId: c.orgId,
          onBehalfOf: c.actingUserId,
          ...(c.context.threadId ? { threadId: c.context.threadId } : {}),
          ...(typeof conversationId === 'string' ? { conversationId } : {}),
          metadata: { agentRunId: c.runId, choices: choices as never },
        });
        return ok({
          posted: { id: message.id, keys: choices.options.map((o) => o.key) },
          note: 'Choice card sent. End the turn now without repeating the options; the answer comes as a new message.',
        });
      },
    }),
    defineTool({
      name: 'request_decision',
      description: decide
        ? `Decide a question you cannot go on without and keep working. ${DECIDE_RULES} Returns {status: "decided", decided_by: "agent", key, choice, reason, decision_id}. With impact "irreversible" the question goes to a person as a choice card and this call WAITS for the answer (default 30m, max 24h): {status: "answered", choice, key, …} or {status: "timed_out"} / {status: "cancelled"}. A decision never replaces a required approval (gates, tool permissions).`
        : 'Ask a person for a decision and WAIT for the answer (this call blocks until the answer or until the time runs out). The question goes as a choice card to this conversation (without a conversation: to a direct message with the person you work for), to the Notice Island and to the Inbox, with a waiting sound. Returns {status: "answered", choice, key, text, answered_by, answered_at} or {status: "timed_out"} / {status: "cancelled"}. Without options the question is Yes / No. Use it when you cannot go on without this decision; when you can end the turn and wait for a message, use ask_choices. A person decision does not replace a required approval (gates, tool permissions).',
      // asking is not a side effect; it must never itself require an approval
      readOnly: true,
      inputSchema: z.object({
        question: z.string().trim().min(1).max(500).describe('the question, briefly'),
        options: z
          .array(decisionOptionInputSchema)
          .max(MAX_CHOICE_OPTIONS)
          .default([])
          .refine((o) => o.length !== 1, 'give at least two options or none (Yes / No)')
          .describe('0 or 2-6 options {label, description?, recommended?}; they get the letters A-F'),
        allow_free_text: z.boolean().default(false).describe('allow answering in your own words'),
        addressee: z
          .string()
          .trim()
          .max(200)
          .optional()
          .describe('who answers: @handle, e-mail or name; by default "channel": anyone who can write in the conversation (in a 1:1 conversation: that person)'),
        timeout: z.string().trim().max(20).optional().describe('how long to wait, e.g. "10m", "2h" (default 30m, max 24h)'),
        expires_at: z.iso.datetime({ offset: true }).optional().describe('or the exact answer deadline (ISO 8601), max 24 h from now'),
        context: z.string().max(MAX_DECISION_CONTEXT).optional().describe('markdown context under the question: what happens after each answer'),
        ...decideFields,
      }),
      handler: async (input, call) => {
        if (decide && recordDecision && !isIrreversible(input)) {
          return decideAndReport(recordDecision, { source: 'request_decision', question: input.question, options: input.options, reason: reasonOf(input), context: input.context });
        }
        const decisions = c.services.optional('chat')?.decisions;
        if (!decisions) return unavailable('chat');
        const now = Date.now();
        let seconds = DEFAULT_AGENT_DECISION_TIMEOUT_SECONDS;
        if (input.expires_at) seconds = Math.ceil((new Date(input.expires_at).getTime() - now) / 1000);
        else if (input.timeout) {
          const parsed = parseDurationSeconds(input.timeout);
          if (parsed === null) return fail('The timeout field takes a time like "30s", "10m", "2h".');
          seconds = parsed;
        }
        if (seconds < MIN_DECISION_TIMEOUT_SECONDS || seconds > MAX_AGENT_DECISION_TIMEOUT_SECONDS) return fail('You can wait for a decision from 10 seconds to 24 hours.');
        const conversationId = c.context['conversationId'];
        let requested: Decision;
        try {
          requested = await decisions.request({
            orgId: c.orgId,
            asker: { kind: 'agent', id: c.agent.id, onBehalfOf: c.actingUserId, runId: c.runId },
            channelId: c.context.channelId ?? null,
            ...(c.context.channelId && c.context.threadId ? { threadId: c.context.threadId } : {}),
            ...(c.context.channelId && typeof conversationId === 'string' ? { conversationId } : {}),
            addressee: input.addressee ?? null,
            question: input.question,
            options: input.options,
            allowFreeText: input.allow_free_text,
            context: input.context ?? null,
            expiresAt: new Date(now + seconds * 1000),
          });
        } catch (err) {
          return fail(err instanceof Error ? err.message : String(err));
        }
        const final = await decisions.wait(requested.id, { timeoutMs: seconds * 1000 + 1000, ...(call?.signal ? { signal: call.signal } : {}) });
        if (final.status === 'pending') {
          // the run is going away (cancelled / stopped): the card stops taking answers
          await decisions.cancel(final.id).catch(() => undefined);
          return fail('Waiting for the decision was stopped; the run was stopped.');
        }
        const outcome = decisionOutcome(final);
        if (outcome.status !== 'timed_out') return ok(outcome);
        // PLQ-561: nobody answered; whatever the agent does next must leave a trace in the transcript
        const recommended = input.options.findIndex((o) => o.recommended);
        return ok({
          ...outcome,
          ...(recommended >= 0 ? { recommended: { key: CHOICE_KEYS[recommended], choice: input.options[recommended]!.label } } : {}),
          note: 'Nobody answered in time. If you go on without the answer, state in your reply which option you took and why, so people can see and change it; do not take an irreversible step without an answer.',
        });
      },
    }),
    defineTool({
      name: 'workflow_gate_decide',
      description:
        'Record your opinion (approve / reject) on a workflow approval gate. It is only an opinion recorded on behalf of your owner: it is not a vote and NEVER replaces the required human approval; the gate still waits for people.',
      inputSchema: z.object({
        runId: z.string().uuid().optional().describe('workflow run (by default the one you work in)'),
        nodeId: z.string().min(1).max(200).describe('id of the gate node (approval)'),
        decision: z.enum(['approve', 'reject']),
        comment: z.string().max(4000).optional().describe('rationale (markdown)'),
      }),
      handler: async (input) => {
        const workflows = c.services.optional('workflows');
        if (!workflows?.decideGateAsAgent) return unavailable('workflows');
        const fromContext = c.context['workflowRunId'];
        const ownRun = typeof fromContext === 'string' ? fromContext : undefined;
        const runId = input.runId ?? ownRun;
        if (!runId) return fail('No workflow run; give runId.');
        // only the gate of the workflow run the agent works in; other gates need the owner's authority
        if (runId !== ownRun && !caps.ownerAuthority) return fail('You can record an opinion only on a gate of the workflow run you work in.');
        const run = await workflows.getRun(runId).catch(() => null);
        if (!run || run.orgId !== c.orgId) return fail('Workflow run not found.');
        try {
          await workflows.decideGateAsAgent({
            runId,
            nodeId: input.nodeId,
            agentId: c.agent.id,
            decision: input.decision,
            onBehalfOfOwner: caps.ownerAuthority,
            ...(input.comment ? { comment: input.comment } : {}),
          });
        } catch (err) {
          return fail(err instanceof Error ? err.message : String(err));
        }
        return ok({ recorded: true, counted: false, note: 'Agent opinion recorded; it does not count as human approval.' });
      },
    }),
  ];
  if (c.setStatusLine) {
    const setStatusLine = c.setStatusLine;
    tools.push(
      defineTool({
        name: 'set_status',
        description:
          'Set your short status visible to the whole team next to your name (e.g. the emoji "🔍" and the text "Reviewing PR #42"). Without expiresInMinutes the status disappears by itself when you finish this run; with expiresInMinutes it stays until then. Empty text and no emoji clear the status. Do not put private details from the conversation in the status; the whole organization sees it.',
        // only the agent's own status: no external side effects
        readOnly: true,
        inputSchema: z.object({
          text: z.string().trim().max(MAX_AGENT_STATUS_TEXT).describe(`what you are doing, briefly (max ${MAX_AGENT_STATUS_TEXT} characters); empty = clear the status`),
          emoji: z.string().trim().max(16).optional().describe('one emoji at the start of the status, e.g. 🔍, 🛠️, ⏳'),
          expiresInMinutes: z.number().int().min(1).max(MAX_AGENT_STATUS_EXPIRY_MINUTES).optional().describe('the status stays until then, also after the run ends'),
        }),
        handler: async (input) => {
          const emoji = input.emoji && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(input.emoji) && !/[\s<>"'`]/.test(input.emoji) ? input.emoji : null;
          if (input.emoji && !emoji) return fail('The emoji field takes only one emoji.');
          const text = input.text.replace(/\s+/g, ' ').trim();
          const expiresAt = input.expiresInMinutes && (text || emoji) ? new Date(Date.now() + input.expiresInMinutes * 60_000).toISOString() : null;
          const line = await setStatusLine({ emoji, text, expiresAt });
          if (!line) return ok({ cleared: true });
          return ok({
            status: { emoji: line.emoji, text: line.text, expiresAt: line.expiresAt },
            note: line.expiresAt ? 'The status stays until the given time.' : 'The status disappears when you finish this run.',
          });
        },
      }),
    );
  }
  if (c.listOpenQuestions) {
    const listOpenQuestions = c.listOpenQuestions;
    tools.push(
      defineTool({
        name: 'list_open_questions',
        description:
          'Check what other agents (and you) already asked a person in the last 7 days: choice cards, approval requests and chat questions, with whether and how they answered. Use it before you ask something, so you do not duplicate questions. You see only questions from conversations the person you act for can read.',
        readOnly: true,
        inputSchema: z.object({
          person: z.string().trim().max(200).optional().describe('id, e-mail or name of the person; by default the person you work for'),
        }),
        handler: async (input) => {
          const res = await listOpenQuestions(input.person || null);
          if (!res.person) return fail('No such person in the organization.');
          return ok({
            person: res.person,
            questions: res.questions.map((q) => ({
              agent: q.agentName,
              kind: q.kind,
              question: q.question,
              askedAt: q.askedAt,
              where: q.where,
              answered: q.answered,
              answer: q.answer,
              answeredAt: q.answeredAt,
            })),
            ...(res.questions.length === 0 ? { note: 'No open or recently answered questions to this person.' } : {}),
          });
        },
      }),
    );
  }
  const off = new Set(c.modulesOff ?? []);
  return off.size ? tools.filter((t) => !off.has(TOOL_MODULE[t.name] ?? '')) : tools;
}
