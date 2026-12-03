/**
 * In-memory fakes of other modules' services for workflow engine tests (no network, no LLM).
 * Not imported by production code.
 */
import type {
  Actor,
  Agent,
  AgentDecision,
  AgentDecisionInput,
  FlowBudgetCheck,
  AgentRun,
  AgentRunEvent,
  AgentRunHandle,
  AgentRunResult,
  AgentsService,
  ChatService,
  CreateTaskInput,
  Id,
  InstalledItem,
  JsonObject,
  KnowledgeDoc,
  KnowledgeService,
  MarketplaceService,
  Message,
  RunAgentOptions,
  Task,
  TasksService,
  UpdateTaskInput,
} from '@hive/contracts';
import type { EventBus } from '../../sdk.ts';

export interface AgentScript {
  result?: string;
  error?: string;
  status?: AgentRunResult['status'];
  hang?: boolean;
}
export type AgentBehaviour = (opts: RunAgentOptions, call: number) => AgentScript | Promise<AgentScript>;

export function agentFixture(orgId: Id, slug: string, name = slug): Agent {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    orgId,
    slug,
    name,
    avatar: null,
    role: 'test',
    description: '',
    persona: '',
    instructions: '',
    model: 'test',
    provider: 'fake',
    skills: [],
    apps: [],
    permissions: 'full',
    knowledgeScope: { kind: 'org' },
    authorId: null,
    version: '1.0.0',
    source: 'custom',
    status: 'idle',
    createdAt: now,
    updatedAt: now,
  };
}

export const FAKE_PROVIDERS = ['claude', 'codex', 'gemini'];

function fakeRunModel(options: RunAgentOptions, agent: Agent | undefined): Pick<AgentRunHandle, 'provider' | 'model' | 'reviewer'> {
  if (options.provider || options.model) return { provider: options.provider ?? agent?.provider ?? 'fake', model: options.model ?? agent?.model ?? null };
  const spec = options.reviewer;
  if (!spec) return { provider: agent?.provider ?? 'fake', model: agent?.model ?? null };
  const authors = [...(options.context?.authorModels ?? []), ...(options.context?.otherReviewers ?? [])];
  const provider = spec.kind === 'model' ? spec.provider : (FAKE_PROVIDERS.find((p) => !authors.some((a) => a.provider === p)) ?? FAKE_PROVIDERS[0]!);
  const model = spec.kind === 'model' ? (spec.model ?? null) : `${provider}-m`;
  return { provider, model, reviewer: { spec, provider, model, reason: spec.kind === 'model' ? 'model' : 'other_provider', authors: options.context?.authorModels ?? [], skipped: [] } };
}

export class FakeAgents implements Pick<AgentsService, 'runAgent' | 'getAgent' | 'getAgentBySlug' | 'listAgents' | 'getRun' | 'recordDecision' | 'checkFlowBudget'> {
  agents: Agent[] = [];
  calls: { agentId: Id; options: RunAgentOptions; runId: Id }[] = [];
  runs = new Map<Id, AgentRun>();
  cancelled: Id[] = [];
  reattached: Id[] = [];
  behaviour: Record<string, AgentBehaviour> = {};
  /** PLQ-541: set by a test to answer the findings judge (absent = unavailable) */
  quickJudge?: AgentsService['quickJudge'];

  add(agent: Agent, behaviour: AgentBehaviour): Agent {
    this.agents.push(agent);
    this.behaviour[agent.id] = behaviour;
    return agent;
  }

  callsFor(slug: string) {
    const agent = this.agents.find((a) => a.slug === slug);
    return this.calls.filter((c) => c.agentId === agent?.id);
  }

  /** idempotency key → handle (a second runAgent with the key re-attaches) */
  byKey = new Map<string, AgentRunHandle>();

  async runAgent(agentId: Id, options: RunAgentOptions): Promise<AgentRunHandle> {
    const existing = options.idempotencyKey ? this.byKey.get(`${agentId}:${options.idempotencyKey}`) : undefined;
    if (existing) {
      this.reattached.push(existing.runId);
      return existing;
    }
    const runId = crypto.randomUUID();
    const call = this.calls.filter((c) => c.agentId === agentId).length;
    this.calls.push({ agentId, options, runId });
    const listeners = new Set<(e: AgentRunEvent) => void>();
    const events: AgentRunEvent[] = [];
    const emit = (e: AgentRunEvent) => {
      events.push(e);
      listeners.forEach((l) => l(e));
    };
    let finish!: (r: AgentRunResult) => void;
    const done = new Promise<AgentRunResult>((r) => (finish = r));
    const run: AgentRun = {
      id: runId,
      agentId,
      orgId: '',
      actingUserId: options.actingUserId,
      status: 'running',
      prompt: options.prompt,
      context: options.context ?? {},
      result: null,
      error: null,
      usage: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.runs.set(runId, run);
    const complete = (r: AgentRunResult) => {
      run.status = r.status;
      run.result = r.result;
      run.error = r.error;
      run.finishedAt = new Date().toISOString();
      emit({ type: 'done', result: r.result, status: r.status });
      finish(r);
    };
    this.#finishers.set(runId, complete);
    const agent = this.agents.find((a) => a.id === agentId);
    const handle: AgentRunHandle = {
      runId,
      agentId,
      // like the real run manager: the run's provider / model (PLQ-539 overrides), a concrete
      // reviewer (PLQ-540) or, for "different from the author", the first of FAKE_PROVIDERS that
      // no other reviewer of the review took yet (PLQ-541)
      ...fakeRunModel(options, agent),
      events: (async function* () {
        for (const e of events) yield e;
      })(),
      onEvent: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      done,
      cancel: async () => {
        if (run.status !== 'running') return;
        this.cancelled.push(runId);
        complete({ runId, status: 'cancelled', result: null, error: 'Cancelled' });
      },
    };
    if (options.idempotencyKey) this.byKey.set(`${agentId}:${options.idempotencyKey}`, handle);
    options.signal?.addEventListener('abort', () => void handle.cancel(), { once: true });
    queueMicrotask(async () => {
      const b: AgentScript = await (this.behaviour[agentId] ?? ((): AgentScript => ({ result: 'ok' })))(options, call);
      if (b.hang) return;
      emit({ type: 'tool_use', id: 't1', name: 'search_knowledge', input: {} });
      emit({ type: 'message', text: `Working on: ${options.prompt.slice(0, 30)}` });
      if (run.status !== 'running') return;
      complete({ runId, status: b.status ?? (b.error ? 'failed' : 'succeeded'), result: b.result ?? null, error: b.error ?? null });
    });
    return handle;
  }

  /** finish a hanging agent run (simulates a run that survived a server restart) */
  finish(runId: Id, result: string): void {
    this.#finishers.get(runId)?.({ runId, status: 'succeeded', result, error: null });
  }
  readonly #finishers = new Map<Id, (r: AgentRunResult) => void>();

  async getAgent(agentId: Id) {
    return this.agents.find((a) => a.id === agentId) ?? null;
  }
  async getAgentBySlug(orgId: Id, slug: string) {
    return this.agents.find((a) => a.orgId === orgId && a.slug === slug) ?? null;
  }
  async listAgents(orgId: Id) {
    return this.agents.filter((a) => a.orgId === orgId);
  }
  async getRun(runId: Id) {
    return this.runs.get(runId) ?? null;
  }

  /** PLQ-561 PR 7: flow budget checks of workflow steps (`budgetAllowed` false parks the flow) */
  budgetAllowed = true;
  budgetChecks: Parameters<NonNullable<AgentsService['checkFlowBudget']>>[0][] = [];
  async checkFlowBudget(input: Parameters<NonNullable<AgentsService['checkFlowBudget']>>[0]): Promise<FlowBudgetCheck> {
    this.budgetChecks.push(input);
    const hits = this.budgetAllowed ? [] : [{ limit: 'runs', used: 50, allowed: 50 }];
    return { allowed: this.budgetAllowed, flow: { flowId: input.flowId, status: this.budgetAllowed ? 'active' : 'parked', stop: this.budgetAllowed ? null : { hits } } } as unknown as FlowBudgetCheck;
  }

  /** PLQ-561: decisions recorded by decision points (like the agents module: only decide-and-report runs) */
  decisions: { id: Id; runId: Id; flowId: Id; decision: AgentDecisionInput }[] = [];
  async recordDecision(input: { runId: Id; decision: AgentDecisionInput }): Promise<AgentDecision> {
    const call = this.calls.find((c) => c.runId === input.runId);
    if (!call?.options.longFlow || call.options.longFlow.settings.mode !== 'decide_and_report') throw new Error('The run is not in "Decide and report" mode');
    const id = crypto.randomUUID();
    this.decisions.push({ id, runId: input.runId, flowId: call.options.longFlow.flowId ?? input.runId, decision: input.decision });
    return { id } as AgentDecision;
  }
}

export class FakeChat implements Pick<ChatService, 'postMessage' | 'getThreadTranscript' | 'getChannelUserIds' | 'ensureDirectChannel'> {
  messages: { channelId: Id; body: string; author: Actor; metadata?: JsonObject }[] = [];
  dms: { orgId: Id; members: { kind: 'user' | 'agent'; id: Id }[] }[] = [];
  async postMessage(input: { channelId: Id; author: Actor; body: string; metadata?: JsonObject }): Promise<Message> {
    this.messages.push({ channelId: input.channelId, body: input.body, author: input.author, ...(input.metadata ? { metadata: input.metadata } : {}) });
    return {
      id: crypto.randomUUID(),
      channelId: input.channelId,
      threadId: null,
      author: input.author,
      body: input.body,
      mentions: [],
      reactions: [],
      attachments: [],
      replyCount: 0,
      metadata: input.metadata ?? {},
      editedAt: null,
      deletedAt: null,
      createdAt: new Date().toISOString(),
    };
  }
  async getThreadTranscript() {
    return { channelId: '', threadId: null, messages: [], markdown: '' };
  }
  async getChannelUserIds() {
    return [];
  }
  async ensureDirectChannel(input: { orgId: Id; members: { kind: 'user' | 'agent'; id: Id }[] }) {
    this.dms.push(input);
    return { channelId: `dm-${input.members.map((m) => m.id).join('-')}` };
  }
}

export class FakeTasks implements Pick<TasksService, 'createTask' | 'updateTask' | 'getTask'> {
  tasks = new Map<Id, Task>();
  #n = 0;
  readonly bus: EventBus;
  constructor(bus: EventBus) {
    this.bus = bus;
  }
  async createTask(input: CreateTaskInput, actor: Actor): Promise<Task> {
    const now = new Date().toISOString();
    const task: Task = {
      id: crypto.randomUUID(),
      orgId: input.orgId,
      projectId: input.projectId,
      boardId: input.boardId ?? 'board-default',
      repoId: input.repoId ?? null,
      number: ++this.#n,
      title: input.title,
      description: input.description ?? '',
      status: input.status ?? 'todo',
      priority: input.priority ?? 'none',
      assignee: input.assignee ?? null,
      labels: input.labels ?? [],
      source: input.source ?? { kind: 'hive' },
      context: input.context ?? {},
      links: input.links ?? [],
      position: this.#n,
      createdBy: actor,
      createdAt: now,
      updatedAt: now,
      dueAt: null,
    };
    this.tasks.set(task.id, task);
    await this.bus.emit('task.created', { task });
    return task;
  }
  async updateTask(taskId: Id, patch: UpdateTaskInput): Promise<Task> {
    const cur = this.tasks.get(taskId);
    if (!cur) throw new Error('no task');
    const next = { ...cur, ...patch, updatedAt: new Date().toISOString() } as Task;
    this.tasks.set(taskId, next);
    await this.bus.emit('task.updated', { task: next, changes: Object.keys(patch) as (keyof Task)[] });
    return next;
  }
  dedupe = new Map<string, Id>();
  async createTaskDeduped(input: CreateTaskInput & { dedupeKey: string }, actor: Actor): Promise<{ task: Task; reused: boolean }> {
    const id = this.dedupe.get(`${input.orgId}:${input.dedupeKey}`);
    const existing = id ? this.tasks.get(id) : undefined;
    if (existing && existing.status !== 'done') return { task: existing, reused: true };
    const { dedupeKey, ...rest } = input;
    const task = await this.createTask(rest, actor);
    this.dedupe.set(`${input.orgId}:${dedupeKey}`, task.id);
    return { task, reused: false };
  }
  async findTaskByDedupeKey(orgId: Id, key: string): Promise<Task | null> {
    const id = this.dedupe.get(`${orgId}:${key}`);
    return (id && this.tasks.get(id)) || null;
  }
  async getTask(taskId: Id) {
    return this.tasks.get(taskId) ?? null;
  }
  async listTasks(filter: { projectId?: Id }) {
    return [...this.tasks.values()].filter((t) => t.projectId === filter.projectId);
  }
}

export class FakeKnowledge implements Pick<KnowledgeService, 'write' | 'search' | 'get' | 'remember' | 'recall' | 'guidelinesFor'> {
  docs: KnowledgeDoc[] = [];
  async write(input: Parameters<KnowledgeService['write']>[0]): Promise<KnowledgeDoc> {
    const now = new Date().toISOString();
    const doc: KnowledgeDoc = {
      id: crypto.randomUUID(),
      scope: input.scope,
      type: input.type,
      title: input.title,
      body: input.body,
      tags: input.tags ?? [],
      links: input.links ?? [],
      author: input.author,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    this.docs.push(doc);
    return doc;
  }
  async search() {
    return [];
  }
  async get(id: Id) {
    return this.docs.find((d) => d.id === id) ?? null;
  }
  async remember(): Promise<never> {
    throw new Error('not implemented in fake');
  }
  async recall() {
    return [];
  }
  async guidelinesFor() {
    return { docs: [], text: '' };
  }
}

export type FakeCheck = (input: Record<string, unknown>, key: string) => { status: 'found'; output: JsonObject } | { status: 'not_found' } | { status: 'unknown'; reason: string };

export class FakeMarketplace implements Pick<MarketplaceService, 'list' | 'install' | 'uninstall' | 'getInstalled' | 'getInstalledItem'> {
  actions: { app: string; action: string; input: JsonObject }[] = [];
  failNext = 0;
  /** next N calls never return (simulates a crash while the integration call is in flight) */
  hangNext = 0;
  /** `actionChecks` of the fake app plugins, keyed by action name ("github.comment") */
  checks: Record<string, FakeCheck> = {};
  checkCalls: { action: string; key: string }[] = [];
  async runAppAction(input: { orgId: Id; action: string; input: unknown }): Promise<JsonObject> {
    const params = input.input as JsonObject;
    this.actions.push({ app: input.action.split('.')[0]!, action: input.action, input: params });
    if (this.hangNext > 0) {
      this.hangNext--;
      return new Promise<JsonObject>(() => {});
    }
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('GitHub: 502 Bad Gateway');
    }
    return { ok: true, url: `https://github.com/${String(params['repo'])}/pull/${String(params['number'])}#comment` };
  }
  async getAppContext(input: { orgId: Id; slug: string }) {
    const actionChecks = Object.fromEntries(
      Object.entries(this.checks)
        .filter(([action]) => action.startsWith(`${input.slug}.`))
        .map(([action, fn]) => [
          action,
          {
            check: async (_ctx: unknown, params: Record<string, unknown>, key: string) => {
              this.checkCalls.push({ action, key });
              return fn(params, key);
            },
          },
        ]),
    );
    return { plugin: { slug: input.slug, actionChecks }, context: { orgId: input.orgId, settings: {} } };
  }
  async list() {
    return [];
  }
  async install(): Promise<never> {
    throw new Error('not implemented in fake');
  }
  async uninstall() {}
  async getInstalled() {
    return [];
  }
  /** null = let the workflows module normalize the raw workflow.json itself */
  async getWorkflowGraph(): Promise<null> {
    return null;
  }
  items = new Map<string, InstalledItem>();
  async getInstalledItem(input: { orgId: Id; kind: string; slug: string }) {
    return this.items.get(`${input.kind}:${input.slug}`) ?? null;
  }
}
