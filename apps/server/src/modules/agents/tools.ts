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
  type AgentStatusLine,
  type Decision,
  type MessageChoices,
  type OpenQuestion,
} from '@hive/contracts';
import type { Actor, AgentRunContext, Id, KnowledgeDoc, KnowledgeScope, KnowledgeSearchInput, KnowledgeService, KnowledgeWriteInput, TaskPriority, UpdateTaskInput } from '@hive/contracts';
import { defineTool, type ToolDefinition, type ToolResult } from '@hive/plugin-sdk';
import type { ServiceRegistry } from '../../sdk.ts';
import type { ApprovalOutcome } from './approvals.ts';
import { FULL_CAPABILITIES, type RunCapabilities } from './policy.ts';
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
  /** v3 (PLAN §15.1 p.3b): what the run's provenance allows (default: everything — v2) */
  capabilities?: RunCapabilities;
  /** F11 `set_status`: store the agent's status line for this run (absent = tool unavailable) */
  setStatusLine?(input: { emoji: string | null; text: string; expiresAt: string | null }): Promise<AgentStatusLine | null>;
  /**
   * U5 `list_open_questions`: questions agents asked a person (`person`: user id, e-mail or name;
   * absent = the person the run works for), filtered to what the acting user may read.
   */
  listOpenQuestions?(person: string | null): Promise<{ person: { id: Id; name: string } | null; questions: OpenQuestion[] }>;
}

const NO_AGENT_MEMORY = 'Ten przebieg nie ma dostępu do pamięci agenta ani jego prywatnej wiedzy — uruchomił go webhook, zdarzenie albo inna osoba niż właściciel agenta.';
const NO_PERSONAL_MEMORY = 'Ten przebieg nie ma dostępu do osobistej pamięci ani prywatnej wiedzy osoby, na której koncie działa — uruchomił go webhook, zdarzenie albo ktoś inny.';

/** knowledge implementations may expose an access-checked read (duck-typed) */
type KnowledgeWithRead = KnowledgeService & { readDoc?: (i: { docId: Id; viewer: Actor; actingUserId?: Id }) => Promise<KnowledgeDoc | null> };

const KNOWLEDGE_TYPES = ['note', 'prd', 'adr', 'acceptance_criteria', 'guideline', 'artifact'] as const;
const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const satisfies readonly TaskPriority[];
/** a repository reference that is an id (PLQ-454): it names its own project */
const UUID_REF = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ok = (value: unknown): ToolResult => ({ content: JSON.parse(JSON.stringify(value ?? null)) as never });
const fail = (message: string): ToolResult => ({ content: message, isError: true });

function unavailable(name: string): ToolResult {
  return fail(`Moduł „${name}” nie jest dostępny na tym serwerze Hive5.`);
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

  const scopeFor = (kind: 'org' | 'project' | 'user' | 'agent', projectId?: Id): KnowledgeScope | string => {
    switch (kind) {
      case 'org':
        return { kind: 'org', orgId: c.orgId };
      case 'project': {
        const pid = projectId ?? defaultProjectId;
        return pid ? { kind: 'project', orgId: c.orgId, projectId: pid } : 'Brak projektu — podaj projectId albo wybierz zakres org.';
      }
      case 'user':
        return { kind: 'user', orgId: c.orgId, userId: c.actingUserId };
      case 'agent':
        return { kind: 'agent', orgId: c.orgId, agentId: c.agent.id };
    }
  };

  const tools: ToolDefinition[] = [
    defineTool({
      name: 'search_knowledge',
      description:
        'Szukaj w bazie wiedzy organizacji (notatki, PRD, ADR, kryteria akceptacji, zasady). Domyślnie wyszukiwanie hybrydowe: słowa kluczowe + znaczenie (gdy organizacja ma włączone wyszukiwanie semantyczne). Zwraca tytuły, fragmenty, id dokumentów i trafność.',
      readOnly: true,
      inputSchema: z.object({
        query: z.string().min(1).describe('zapytanie — słowa kluczowe albo opis tego, czego szukasz, własnymi słowami'),
        mode: z.enum(['hybrid', 'fulltext', 'semantic']).optional().describe('tryb: hybrid (domyślny), fulltext = tylko słowa kluczowe, semantic = tylko znaczenie'),
        scopes: z
          .array(z.enum(['org', 'project', 'user', 'agent']))
          .optional()
          .describe('zakresy wiedzy (domyślnie wszystkie dostępne)'),
        projectId: z.string().uuid().optional(),
        types: z.array(z.enum(KNOWLEDGE_TYPES)).optional(),
        limit: z.number().int().min(1).max(20).default(8),
      }),
      handler: async (input) => {
        const knowledge = c.services.optional('knowledge');
        if (!knowledge) return unavailable('knowledge');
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
      description: 'Przeczytaj pełną treść dokumentu wiedzy po id (z search_knowledge).',
      readOnly: true,
      inputSchema: z.object({ id: z.string().uuid() }),
      handler: async ({ id }) => {
        const k = c.services.optional('knowledge') as KnowledgeWithRead | undefined;
        if (!k) return unavailable('knowledge');
        const doc = k.readDoc ? await k.readDoc({ docId: id, viewer: agentActor, actingUserId: c.actingUserId }) : await k.get(id);
        if (!doc || !canAgentRead(doc, c.orgId, c.agent.id, c.actingUserId)) return fail('Nie znaleziono dokumentu albo brak dostępu.');
        if (!docAllowed(doc)) return fail(scopeRefusal(doc.scope.kind as 'org') ?? 'Brak dostępu.');
        return ok({ ...docSummary(doc), body: doc.body, links: doc.links });
      },
    }),
    defineTool({
      name: 'search_code',
      description:
        'Szukaj w kodzie repozytoriów projektu (tylko repozytoria z włączonym indeksowaniem kodu w Wiedza → Kod; projekt może mieć kilka repozytoriów). Dopasowuje identyfikatory (także części camelCase/snake_case), ścieżki i komentarze; tryb hybrydowy dodaje dopasowanie znaczenia. Zwraca ścieżkę, zakres linii, symbol i fragment; więcej linii daje read_code.',
      readOnly: true,
      inputSchema: z.object({
        query: z.string().min(1).describe('identyfikator, fraza albo pytanie o kod'),
        projectId: z.string().uuid().optional().describe('domyślnie projekt bieżącego zadania/agenta'),
        repo: z
          .string()
          .max(200)
          .optional()
          .describe('tylko to repozytorium projektu: slug z mapy repozytoriów, owner/nazwa z GitHuba albo id; domyślnie wszystkie zaindeksowane repozytoria projektu'),
        language: z.string().max(40).optional().describe('np. ts, tsx, python, go, rust, markdown, sql'),
        path: z.string().max(300).optional().describe('tylko pliki pod tą ścieżką, np. "apps/server/"'),
        mode: z.enum(['hybrid', 'fulltext', 'semantic']).optional(),
        limit: z.number().int().min(1).max(20).default(8),
      }),
      handler: async (input) => {
        const knowledge = c.services.optional('knowledge');
        if (!knowledge?.searchCode) return unavailable('knowledge');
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
          return fail(err instanceof Error ? err.message : 'Nie udało się przeszukać kodu.');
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
          ...(res.hits.length === 0 ? { note: 'Brak wyników — kod tego projektu może nie być zaindeksowany (Wiedza → Kod).' } : {}),
        });
      },
    }),
    defineTool({
      name: 'read_code',
      description:
        'Przeczytaj linie zaindeksowanego pliku z repozytorium projektu (stan z zaindeksowanego commita; maks. 400 linii). projectId, repo i path weź z search_code. Bez repo najpierw szukane jest w głównym repozytorium projektu.',
      readOnly: true,
      inputSchema: z.object({
        projectId: z.string().uuid().optional().describe('domyślnie projekt bieżącego zadania/agenta'),
        repo: z.string().max(200).optional().describe('slug repozytorium z search_code, owner/nazwa z GitHuba albo id'),
        path: z.string().min(1).max(1000),
        startLine: z.number().int().min(1).optional(),
        endLine: z.number().int().min(1).optional(),
      }),
      handler: async (input) => {
        const knowledge = c.services.optional('knowledge');
        if (!knowledge?.readCode) return unavailable('knowledge');
        const projectId = input.projectId ?? (input.repo && UUID_REF.test(input.repo) ? undefined : defaultProjectId);
        if (!projectId && !input.repo) return fail('Podaj projectId albo repo pliku (z search_code).');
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
          return fail(err instanceof Error ? err.message : 'Nie udało się przeczytać pliku.');
        }
        if (!file) return fail('Pliku nie ma w indeksie kodu tego projektu.');
        return ok(file);
      },
    }),
    defineTool({
      name: 'write_knowledge',
      description: 'Zapisz lub zaktualizuj dokument w bazie wiedzy (podaj id, aby zaktualizować). Używaj do decyzji, wymagań, ustaleń i artefaktów pracy.',
      inputSchema: z.object({
        id: z.string().uuid().optional(),
        title: z.string().min(1).max(300),
        body: z.string().min(1).max(200_000).describe('treść w markdown'),
        type: z.enum(KNOWLEDGE_TYPES).default('note'),
        scope: z.enum(['org', 'project', 'user', 'agent']).default('project'),
        projectId: z.string().uuid().optional(),
        tags: z.array(z.string().max(40)).max(20).default([]),
      }),
      handler: async (input) => {
        const knowledge = c.services.optional('knowledge');
        if (!knowledge) return unavailable('knowledge');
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
        'Zapamiętaj trwały fakt: o użytkowniku, w imieniu którego działasz (about=user, np. preferencje), albo własny wniosek na przyszłość (about=agent — wspólna pamięć agenta, widoczna dla całego zespołu, który z Tobą rozmawia; nie zapisuj tam prywatnych spraw z rozmowy prywatnej).',
      // internal memory only — no external side effects, so it never needs an approval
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
        const item = await knowledge.remember({ orgId: c.orgId, owner, content: input.content, tags: input.tags });
        return ok({ remembered: { id: item.id, about: input.about } });
      },
    }),
    defineTool({
      name: 'recall',
      description: 'Przypomnij sobie zapamiętane fakty o użytkowniku i/lub własne wnioski (opcjonalnie filtrowane zapytaniem).',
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
              knowledge.recall({ orgId: c.orgId, owner, limit: input.limit, ...(input.query ? { query: input.query } : {}), ...(owner.kind === 'agent' && sharedOnly ? { sharedOnly } : {}) }),
            ),
          )
        ).flat();
        return ok({ memories: items.map((m) => ({ id: m.id, about: m.owner.kind, content: m.content, tags: m.tags, createdAt: m.createdAt })) });
      },
    }),
    defineTool({
      name: 'get_task',
      description: 'Pobierz zadanie z tablicy (tytuł, opis, status, przypisanie, kontekst).',
      readOnly: true,
      inputSchema: z.object({ taskId: z.string().uuid() }),
      handler: async ({ taskId }) => {
        const tasks = c.services.optional('tasks');
        if (!tasks) return unavailable('tasks');
        const task = await tasks.getTask(taskId);
        if (!task || task.orgId !== c.orgId) return fail('Nie znaleziono zadania.');
        return ok({ task });
      },
    }),
    defineTool({
      name: 'create_task',
      description: 'Utwórz zadanie na tablicy kanban projektu.',
      inputSchema: z.object({
        title: z.string().min(1).max(300),
        description: z.string().max(50_000).default(''),
        projectId: z.string().uuid().optional().describe('domyślnie projekt bieżącego zlecenia'),
        status: z.string().max(40).optional(),
        priority: z.enum(PRIORITIES).default('none'),
        labels: z.array(z.string().max(40)).max(20).default([]),
        assignToMe: z.boolean().default(false).describe('przypisz zadanie do siebie (agenta)'),
      }),
      handler: async (input) => {
        const tasks = c.services.optional('tasks');
        if (!tasks) return unavailable('tasks');
        const projectId = input.projectId ?? defaultProjectId;
        if (!projectId) return fail('Brak projektu — podaj projectId.');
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
      description: 'Zaktualizuj zadanie: status (np. in_progress, in_review, done), tytuł, opis, priorytet, etykiety albo przypisanie.',
      inputSchema: z.object({
        taskId: z.string().uuid().optional().describe('domyślnie zadanie bieżącego zlecenia'),
        title: z.string().min(1).max(300).optional(),
        description: z.string().max(50_000).optional(),
        status: z.string().max(40).optional(),
        priority: z.enum(PRIORITIES).optional(),
        labels: z.array(z.string().max(40)).max(20).optional(),
        assignee: z.enum(['me', 'acting_user', 'nobody']).optional().describe('me = ten agent, acting_user = osoba, w imieniu której działasz'),
      }),
      handler: async (input) => {
        const tasks = c.services.optional('tasks');
        if (!tasks) return unavailable('tasks');
        const taskId = input.taskId ?? c.context.taskId;
        if (!taskId) return fail('Podaj taskId.');
        const existing = await tasks.getTask(taskId);
        if (!existing || existing.orgId !== c.orgId) return fail('Nie znaleziono zadania.');
        const patch: UpdateTaskInput = {};
        if (input.title !== undefined) patch.title = input.title;
        if (input.description !== undefined) patch.description = input.description;
        if (input.status !== undefined) patch.status = input.status;
        if (input.priority !== undefined) patch.priority = input.priority;
        if (input.labels !== undefined) patch.labels = input.labels;
        if (input.assignee) patch.assignee = input.assignee === 'me' ? agentActor : input.assignee === 'acting_user' ? { kind: 'user', id: c.actingUserId } : null;
        if (Object.keys(patch).length === 0) return fail('Nic do zmiany.');
        const task = await tasks.updateTask(taskId, patch, agentActor);
        return ok({ task: { id: task.id, number: task.number, title: task.title, status: task.status, priority: task.priority } });
      },
    }),
    defineTool({
      name: 'post_message',
      description: 'Wyślij wiadomość na czacie zespołu (domyślnie do rozmowy, z której pochodzi zlecenie). Markdown, @wzmianki.',
      inputSchema: z.object({
        body: z.string().min(1).max(40_000),
        channelId: z.string().uuid().optional(),
        threadId: z.string().uuid().optional().describe('id wiadomości-korzenia wątku'),
      }),
      handler: async (input) => {
        const chat = c.services.optional('chat');
        if (!chat) return unavailable('chat');
        const channelId = input.channelId ?? c.context.channelId;
        if (!channelId) return fail('Brak kanału — podaj channelId.');
        // PLAN §15.1 p.3b: without the owner's authority only this conversation and public channels
        if (!caps.postAnywhere && channelId !== c.context.channelId) {
          const channel = await chat.getChannel(channelId).catch(() => null);
          if (!channel || channel.kind !== 'public' || channel.orgId !== c.orgId) {
            return fail('Ten przebieg może pisać tylko w rozmowie, z której pochodzi zlecenie, i na kanałach publicznych — uruchomił go webhook, zdarzenie albo ktoś inny niż właściciel.');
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
      description: 'Poproś człowieka (osobę, w imieniu której działasz) o akceptację, decyzję lub informację i poczekaj na odpowiedź. Używaj przed ryzykownymi krokami albo gdy potrzebujesz decyzji.',
      // asking is not a side effect; it must never itself require an approval
      readOnly: true,
      inputSchema: z.object({
        title: z.string().min(1).max(300).describe('krótkie pytanie / co ma zostać zatwierdzone'),
        detail: z.string().max(20_000).default('').describe('szczegóły, plan, kryteria (markdown)'),
      }),
      handler: async (input) => {
        const outcome = await c.requestApproval({ title: input.title, detail: input.detail });
        if (outcome.status === 'cancelled') return fail('Prośba o akceptację została anulowana.');
        return ok({ decision: outcome.approved ? 'approved' : 'rejected', comment: outcome.comment ?? '' });
      },
    }),
    defineTool({
      name: 'propose_instructions_change',
      description:
        'Zaproponuj zmianę własnych instrukcji (np. po korekcie od człowieka albo gdy widzisz regułę, której brakuje). Podaj PEŁNY nowy tekst instrukcji i krótkie uzasadnienie. Nic się nie zmienia od razu: właściciel agenta zobaczy różnice i zaakceptuje, poprawi albo odrzuci propozycję. Nowa propozycja zastępuje wcześniejszą, jeszcze nierozstrzygniętą.',
      // only a proposal — a person decides; never needs a tool approval itself
      readOnly: true,
      inputSchema: z.object({
        instructions: z.string().min(1).max(50_000).describe('pełny nowy tekst instrukcji (markdown) — zachowaj to, co ma zostać bez zmian'),
        rationale: z.string().min(1).max(4000).describe('dlaczego ta zmiana: co poszło nie tak albo czego brakuje (1–3 zdania)'),
      }),
      handler: async (input) => {
        const agents = c.services.optional('agents');
        if (!agents?.proposeInstructionsChange) return unavailable('agents');
        try {
          const r = await agents.proposeInstructionsChange({ agentId: c.agent.id, runId: c.runId, actingUserId: c.actingUserId, instructions: input.instructions, rationale: input.rationale });
          return ok({
            proposalId: r.proposalId,
            status: 'pending',
            note: `Propozycja czeka na decyzję ${r.ownerName ? `właściciela (${r.ownerName})` : 'właściciela agenta'}. Do tego czasu obowiązują dotychczasowe instrukcje.`,
          });
        } catch (err) {
          return fail(err instanceof Error ? err.message : String(err));
        }
      },
    }),
    defineTool({
      name: 'ask_choices',
      description:
        'Zadaj osobie w tej rozmowie pytanie z gotowymi odpowiedziami (karta wyboru A–F, maks. 6 opcji, opcjonalnie „Inna odpowiedź…”). Używaj, gdy potrzebujesz decyzji spośród kilku jasnych wariantów — zamiast numerowanej listy w tekście. Po wywołaniu zakończ turę i nie powtarzaj opcji w odpowiedzi: wybór przyjdzie jako zwykła wiadomość tej osoby i uruchomi Cię ponownie.',
      // asking is not a side effect; it must never itself require an approval
      readOnly: true,
      inputSchema: z.object({
        question: z.string().min(1).max(500).describe('pytanie, krótko'),
        options: z
          .array(z.object({ label: z.string().min(1).max(120).describe('krótka etykieta'), description: z.string().max(300).optional().describe('jedno zdanie wyjaśnienia') }))
          .min(2)
          .max(MAX_CHOICE_OPTIONS)
          .describe('2–6 opcji; dostaną litery A–F w tej kolejności'),
        allowOther: z.boolean().default(true).describe('pozwól odpowiedzieć własnymi słowami'),
        multiple: z.boolean().default(false).describe('można wybrać kilka opcji'),
        answerBy: z.enum(['requester', 'anyone']).default('requester').describe('requester: odpowiada osoba, dla której pracujesz; anyone: każdy, kto może pisać w rozmowie'),
        expiresInMinutes: z.number().int().min(1).max(MAX_CHOICE_EXPIRY_MINUTES).optional().describe('po tym czasie karta przestaje przyjmować odpowiedzi'),
      }),
      handler: async (input) => {
        const chat = c.services.optional('chat');
        if (!chat) return unavailable('chat');
        const channelId = c.context.channelId;
        if (!channelId) return fail('Karta wyboru działa tylko w rozmowie na czacie — ten przebieg nie pochodzi z rozmowy. Zadaj pytanie w odpowiedzi.');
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
          note: 'Karta wyboru wysłana. Zakończ teraz turę bez powtarzania opcji — odpowiedź przyjdzie jako nowa wiadomość.',
        });
      },
    }),
    defineTool({
      name: 'request_decision',
      description:
        'Poproś osobę o decyzję i CZEKAJ na odpowiedź (to wywołanie blokuje się do odpowiedzi albo do upływu czasu). Pytanie trafia jako karta wyboru do tej rozmowy (bez rozmowy: do wiadomości prywatnej z osobą, dla której pracujesz), na Wyspę powiadomień i do Skrzynki — z dźwiękiem oczekiwania. Zwraca {status: "answered", choice, key, text, answered_by, answered_at} albo {status: "timed_out"} / {status: "cancelled"}. Bez opcji pytanie jest typu Tak / Nie. Używaj, gdy bez tej decyzji nie możesz iść dalej; gdy możesz zakończyć turę i poczekać na wiadomość — użyj ask_choices. Decyzja osoby nie zastępuje wymaganej akceptacji (bramki, zgody na narzędzia).',
      // asking is not a side effect; it must never itself require an approval
      readOnly: true,
      inputSchema: z.object({
        question: z.string().trim().min(1).max(500).describe('pytanie, krótko'),
        options: z
          .array(decisionOptionInputSchema)
          .max(MAX_CHOICE_OPTIONS)
          .default([])
          .refine((o) => o.length !== 1, 'podaj co najmniej dwie opcje albo żadnej (Tak / Nie)')
          .describe('0 albo 2–6 opcji {label, description?, recommended?}; dostaną litery A–F'),
        allow_free_text: z.boolean().default(false).describe('pozwól odpowiedzieć własnymi słowami'),
        addressee: z.string().trim().max(200).optional().describe('kto odpowiada: @uchwyt, e-mail albo imię; domyślnie „channel” — każdy, kto może pisać w rozmowie (w rozmowie 1:1: ta osoba)'),
        timeout: z.string().trim().max(20).optional().describe('jak długo czekać, np. „10m”, „2h” (domyślnie 30m, maks. 24h)'),
        expires_at: z.iso.datetime({ offset: true }).optional().describe('albo dokładny termin odpowiedzi (ISO 8601), maks. 24 h od teraz'),
        context: z.string().max(MAX_DECISION_CONTEXT).optional().describe('kontekst w markdown pod pytaniem: co się stanie po każdej odpowiedzi'),
      }),
      handler: async (input, call) => {
        const decisions = c.services.optional('chat')?.decisions;
        if (!decisions) return unavailable('chat');
        const now = Date.now();
        let seconds = DEFAULT_AGENT_DECISION_TIMEOUT_SECONDS;
        if (input.expires_at) seconds = Math.ceil((new Date(input.expires_at).getTime() - now) / 1000);
        else if (input.timeout) {
          const parsed = parseDurationSeconds(input.timeout);
          if (parsed === null) return fail('Pole timeout przyjmuje czas typu „30s”, „10m”, „2h”.');
          seconds = parsed;
        }
        if (seconds < MIN_DECISION_TIMEOUT_SECONDS || seconds > MAX_AGENT_DECISION_TIMEOUT_SECONDS) return fail('Na decyzję możesz czekać od 10 sekund do 24 godzin.');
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
          return fail('Czekanie na decyzję przerwano — przebieg został zatrzymany.');
        }
        return ok(decisionOutcome(final));
      },
    }),
    defineTool({
      name: 'workflow_gate_decide',
      description:
        'Zapisz swoją opinię (zatwierdź / odrzuć) na bramce akceptacji workflow. To tylko opinia zapisana w imieniu Twojego właściciela: nie jest głosem i NIGDY nie zastępuje wymaganej akceptacji człowieka — bramka i tak czeka na ludzi.',
      inputSchema: z.object({
        runId: z.string().uuid().optional().describe('przebieg workflow (domyślnie ten, w którym działasz)'),
        nodeId: z.string().min(1).max(200).describe('id węzła bramki (approval)'),
        decision: z.enum(['approve', 'reject']),
        comment: z.string().max(4000).optional().describe('uzasadnienie (markdown)'),
      }),
      handler: async (input) => {
        const workflows = c.services.optional('workflows');
        if (!workflows?.decideGateAsAgent) return unavailable('workflows');
        const fromContext = c.context['workflowRunId'];
        const ownRun = typeof fromContext === 'string' ? fromContext : undefined;
        const runId = input.runId ?? ownRun;
        if (!runId) return fail('Brak przebiegu workflow — podaj runId.');
        // only the gate of the workflow run the agent works in — other gates need the owner's authority
        if (runId !== ownRun && !caps.ownerAuthority) return fail('Opinię możesz zapisać tylko na bramce przebiegu workflow, w którym działasz.');
        const run = await workflows.getRun(runId).catch(() => null);
        if (!run || run.orgId !== c.orgId) return fail('Nie znaleziono przebiegu workflow.');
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
        return ok({ recorded: true, counted: false, note: 'Opinia agenta zapisana — nie liczy się jako akceptacja człowieka.' });
      },
    }),
  ];
  if (c.setStatusLine) {
    const setStatusLine = c.setStatusLine;
    tools.push(
      defineTool({
        name: 'set_status',
        description:
          'Ustaw swój krótki status widoczny dla całego zespołu obok Twojego imienia (np. emoji „🔍” i tekst „Przeglądam PR #42”). Bez expiresInMinutes status znika sam, gdy skończysz ten przebieg; z expiresInMinutes zostaje do tego czasu. Pusty tekst i brak emoji czyści status. Nie wpisuj w status prywatnych szczegółów z rozmowy — widzi go cała organizacja.',
        // only the agent's own status — no external side effects
        readOnly: true,
        inputSchema: z.object({
          text: z.string().trim().max(MAX_AGENT_STATUS_TEXT).describe(`co robisz, krótko (maks. ${MAX_AGENT_STATUS_TEXT} znaków); pusty = wyczyść status`),
          emoji: z.string().trim().max(16).optional().describe('jedno emoji na początek statusu, np. 🔍, 🛠️, ⏳'),
          expiresInMinutes: z.number().int().min(1).max(MAX_AGENT_STATUS_EXPIRY_MINUTES).optional().describe('status zostaje do tego czasu, także po końcu przebiegu'),
        }),
        handler: async (input) => {
          const emoji = input.emoji && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(input.emoji) && !/[\s<>"'`]/.test(input.emoji) ? input.emoji : null;
          if (input.emoji && !emoji) return fail('Pole emoji przyjmuje tylko jedno emoji.');
          const text = input.text.replace(/\s+/g, ' ').trim();
          const expiresAt = input.expiresInMinutes && (text || emoji) ? new Date(Date.now() + input.expiresInMinutes * 60_000).toISOString() : null;
          const line = await setStatusLine({ emoji, text, expiresAt });
          if (!line) return ok({ cleared: true });
          return ok({
            status: { emoji: line.emoji, text: line.text, expiresAt: line.expiresAt },
            note: line.expiresAt ? 'Status zostanie do podanego czasu.' : 'Status zniknie, gdy skończysz ten przebieg.',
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
          'Sprawdź, o co inni agenci (i Ty) pytali już daną osobę w ostatnich 7 dniach: karty wyboru, prośby o akceptację i pytania na czacie — z informacją, czy i jak odpowiedziała. Użyj, zanim o coś zapytasz, żeby nie dublować pytań. Widzisz tylko pytania z rozmów, które może czytać osoba, w imieniu której działasz.',
        readOnly: true,
        inputSchema: z.object({
          person: z.string().trim().max(200).optional().describe('id, e-mail albo imię osoby; domyślnie osoba, dla której pracujesz'),
        }),
        handler: async (input) => {
          const res = await listOpenQuestions(input.person || null);
          if (!res.person) return fail('Nie znaleziono takiej osoby w organizacji.');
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
            ...(res.questions.length === 0 ? { note: 'Brak otwartych ani niedawno rozstrzygniętych pytań do tej osoby.' } : {}),
          });
        },
      }),
    );
  }
  return tools;
}
