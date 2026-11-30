import type { HookCallbackMatcher, HookEvent, HookInput, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk';

/**
 * Guard hooks (Hive5 PLAN §15.1 p.4) for Agent SDK sessions. The server sends a `guards` spec with
 * the session options (`ProviderSessionOptions.guards`); older servers send nothing and no guard
 * is installed. The same rules run in hive-core (`hive-core hook`) for CLI sessions.
 *
 * - Stop with unfinished TODOs (TodoWrite / Task* tools) sends the agent back to work, at most
 *   `maxPerPrompt` times per prompt.
 * - Reply guard (chat runs): the turn may not end without an answer for the chat.
 * - After context compaction (SessionStart `compact`) the task, its acceptance criteria and the
 *   TODO state are injected again.
 */

export interface GuardSpec {
  todoContinuation: { enabled: boolean; maxPerPrompt: number };
  replyGuard: boolean;
  reinject: { enabled: boolean; context: string };
}

export type GuardKind = 'todo_continuation' | 'reply_guard' | 'compact_reinject';

/** run event emitted when a guard intervened (shown in the activity view) */
export interface GuardEvent {
  type: 'guard';
  guard: GuardKind;
  message: string;
  count?: number;
}

export interface TodoItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | string;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const s = (v: unknown): string => (typeof v === 'string' ? v : '');

/** at most this many reply-guard objections per prompt */
export const MAX_REPLY_OBJECTIONS = 2;
const POST_MESSAGE = /^mcp__[^_].*__post_message$/;

export function parseGuardSpec(raw: unknown): GuardSpec | null {
  if (!isRec(raw)) return null;
  const todo = isRec(raw['todoContinuation']) ? raw['todoContinuation'] : {};
  const reinject = isRec(raw['reinject']) ? raw['reinject'] : {};
  const max = typeof todo['maxPerPrompt'] === 'number' && Number.isFinite(todo['maxPerPrompt']) ? Math.max(0, Math.min(10, Math.floor(todo['maxPerPrompt']))) : 3;
  return {
    todoContinuation: { enabled: todo['enabled'] === true && max > 0, maxPerPrompt: max },
    replyGuard: raw['replyGuard'] === true,
    reinject: { enabled: reinject['enabled'] === true, context: s(reinject['context']).slice(0, 20_000) },
  };
}

export function renderTodos(todos: readonly TodoItem[]): string {
  return todos.map((t) => `- [${t.status === 'completed' ? 'x' : ' '}] ${t.content}${t.status === 'in_progress' ? ' (in progress)' : ''}`).join('\n');
}

export function todoMessage(open: readonly TodoItem[]): string {
  return [
    'Your TODO list has unfinished items:',
    renderTodos(open),
    '',
    'Finish them before you end. If one is already done or cannot be done, update the list (mark it completed or remove it) and briefly explain why.',
  ].join('\n');
}

export const REPLY_MESSAGE =
  'You were called from the team chat, and the turn is ending without a reply. Write a short reply now for the person who called you: what you did, what the result is and whether you need anything from them.';

export function reinjectMessage(context: string, todos: readonly TodoItem[]): string {
  const parts = ['The conversation context was compacted. A reminder of the work state (Hive5):', '', context.trim()];
  if (todos.length) parts.push('', '## TODO list', renderTodos(todos));
  return parts.join('\n').trim();
}

/** Guard state of one session (counters reset with every prompt). */
export class GuardController {
  readonly spec: GuardSpec;
  readonly #emit: (event: GuardEvent) => void;
  /** TodoWrite list (replaced as a whole) */
  #todoList: TodoItem[] = [];
  /** TaskCreate / TaskUpdate items by id */
  readonly #tasks = new Map<string, TodoItem>();
  #todoObjections = 0;
  #replyObjections = 0;
  #replied = false;

  constructor(spec: GuardSpec, emit: (event: GuardEvent) => void) {
    this.spec = spec;
    this.#emit = emit;
  }

  /** a new prompt (turn) starts */
  newPrompt(): void {
    this.#todoObjections = 0;
    this.#replyObjections = 0;
    this.#replied = false;
  }

  todos(): TodoItem[] {
    return [...this.#todoList, ...this.#tasks.values()];
  }

  openTodos(): TodoItem[] {
    return this.todos().filter((t) => t.status !== 'completed' && t.status !== 'deleted' && t.status !== 'cancelled');
  }

  /** PostToolUse */
  onTool(name: string, input: unknown, response?: unknown): void {
    const i = isRec(input) ? input : {};
    if (name === 'TodoWrite' && Array.isArray(i['todos'])) {
      this.#todoList = (i['todos'] as unknown[]).filter(isRec).map((t) => ({ content: s(t['content']) || s(t['activeForm']) || '(no description)', status: s(t['status']) || 'pending' }));
    } else if (name === 'TaskCreate') {
      const r = isRec(response) ? response : {};
      const task = isRec(r['task']) ? r['task'] : r;
      const id = s(task['id']) || s(r['taskId']);
      if (id) this.#tasks.set(id, { content: s(i['subject']) || s(task['subject']) || '(no description)', status: 'pending' });
    } else if (name === 'TaskUpdate') {
      const id = s(i['taskId']) || s(i['id']);
      const status = s(i['status']);
      const existing = id ? this.#tasks.get(id) : undefined;
      if (id && status) this.#tasks.set(id, { content: s(i['subject']) || existing?.content || '(no description)', status });
    } else if (POST_MESSAGE.test(name)) {
      this.#replied = true;
    }
  }

  onTaskCreated(id: string, subject: string): void {
    if (id && !this.#tasks.has(id)) this.#tasks.set(id, { content: subject || '(no description)', status: 'pending' });
  }

  onTaskCompleted(id: string): void {
    const t = this.#tasks.get(id);
    if (t) this.#tasks.set(id, { ...t, status: 'completed' });
  }

  /** Stop hook: block (send the agent back) or let the turn end. */
  stop(lastAssistantMessage: string | undefined): { block: true; reason: string } | { block: false } {
    const { todoContinuation, replyGuard } = this.spec;
    const open = this.openTodos();
    if (todoContinuation.enabled && open.length && this.#todoObjections < todoContinuation.maxPerPrompt) {
      this.#todoObjections++;
      const reason = todoMessage(open);
      this.#emit({ type: 'guard', guard: 'todo_continuation', message: `Unfinished TODOs (${open.length}): the agent goes back to work (${this.#todoObjections}/${todoContinuation.maxPerPrompt}).`, count: this.#todoObjections });
      return { block: true, reason };
    }
    if (replyGuard && !this.#replied && !(lastAssistantMessage ?? '').trim() && this.#replyObjections < MAX_REPLY_OBJECTIONS) {
      this.#replyObjections++;
      this.#emit({ type: 'guard', guard: 'reply_guard', message: `The turn was ending without a reply in the chat: the agent writes a reply (${this.#replyObjections}/${MAX_REPLY_OBJECTIONS}).`, count: this.#replyObjections });
      return { block: true, reason: REPLY_MESSAGE };
    }
    return { block: false };
  }

  /** SessionStart(compact): the text to inject, or null */
  afterCompact(): string | null {
    if (!this.spec.reinject.enabled) return null;
    const todos = this.todos();
    if (!this.spec.reinject.context.trim() && !todos.length) return null;
    this.#emit({ type: 'guard', guard: 'compact_reinject', message: 'After the context compaction the agent was reminded of the task, the acceptance criteria and the TODO list.' });
    return reinjectMessage(this.spec.reinject.context, todos);
  }

  /** SDK hooks of the guards (merged with the session's own hooks). */
  hooks(): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
    const cb = (fn: (input: HookInput) => HookJSONOutput | Promise<HookJSONOutput>): HookCallbackMatcher[] => [{ hooks: [async (input) => fn(input)] }];
    return {
      UserPromptSubmit: cb(() => {
        this.newPrompt();
        return {};
      }),
      PostToolUse: cb((input) => {
        if (input.hook_event_name === 'PostToolUse') this.onTool(input.tool_name, input.tool_input, input.tool_response);
        return {};
      }),
      TaskCreated: cb((input) => {
        if (input.hook_event_name === 'TaskCreated') this.onTaskCreated(input.task_id, input.task_subject);
        return {};
      }),
      TaskCompleted: cb((input) => {
        if (input.hook_event_name === 'TaskCompleted') this.onTaskCompleted(input.task_id);
        return {};
      }),
      Stop: cb((input) => {
        if (input.hook_event_name !== 'Stop') return {};
        const d = this.stop(input.last_assistant_message);
        return d.block ? { decision: 'block', reason: d.reason } : {};
      }),
      SessionStart: cb((input) => {
        if (input.hook_event_name !== 'SessionStart' || input.source !== 'compact') return {};
        const text = this.afterCompact();
        return text ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } } : {};
      }),
    };
  }
}
