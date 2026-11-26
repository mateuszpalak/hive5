import type { RunGuardSpec } from '@hive/contracts';
import { DEFAULT_AGENT_GUARDS, agentGuardSettingsSchema, type AgentGuardSettings, type AgentRunContext } from '@hive/contracts';

/**
 * PLAN §15.1 p.4 — guard hooks that keep an agent on task. The server decides what applies to a
 * run and hands the same `RunGuardSpec` to every runtime:
 *
 * - in-process Agent SDK → `ProviderSessionOptions.guards` → SDK hooks (plugins/claude ≥ 1.4.0);
 * - hive-core (server) and device runs → `agent.guards` / `RunnerJob.guards` → the daemon writes a
 *   settings file with command hooks (`hive-core hook`) into the session's per-run directory and
 *   passes it with `--settings` (repository settings stay off).
 *
 * Hooks: Stop with unfinished TODOs sends the agent back (max `maxPerPrompt` per prompt), the reply
 * guard (chat runs: the turn cannot end without an answer), and after context compaction the task,
 * its acceptance criteria and the TODO state are injected again (SessionStart `compact`).
 */
export type { RunGuardSpec } from '@hive/contracts';

/** Parse stored settings (null / partial / invalid → defaults). */
export function guardSettingsOf(raw: unknown): AgentGuardSettings {
  const parsed = agentGuardSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : DEFAULT_AGENT_GUARDS;
}

/** Runs started by a chat message (@mention / DM) answer in the chat. */
export function isChatInvoked(context: AgentRunContext): boolean {
  return typeof context['chatMessageId'] === 'string' && Boolean(context.channelId);
}

const CRITERIA_HEADING = /^#{1,6}\s*(kryteria akceptacji|acceptance criteria|definition of done|definicja ukończenia)\b.*$/im;

/** The „Kryteria akceptacji” section of a markdown text (until the next heading of the same or higher level). */
export function extractAcceptanceCriteria(markdown: string): string | null {
  const m = CRITERIA_HEADING.exec(markdown);
  if (!m) return null;
  const level = /^#+/.exec(m[0])![0].length;
  const rest = markdown.slice(m.index + m[0].length);
  const next = new RegExp(`^#{1,${level}}\\s`, 'm').exec(rest);
  const body = (next ? rest.slice(0, next.index) : rest).trim();
  return body || null;
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Text re-injected after compaction: what the run is about and how it will be judged. */
export function reinjectContext(input: {
  prompt: string;
  task?: { number: number; title: string; description: string; status?: string } | null;
  criteria?: string | null;
}): string {
  const parts: string[] = ['## Polecenie', clip(input.prompt.trim(), 4000)];
  if (input.task) {
    parts.push('', `## Zadanie #${input.task.number}: ${input.task.title}`);
    if (input.task.status) parts.push(`Status: ${input.task.status}`);
    if (input.task.description.trim()) parts.push('', clip(input.task.description.trim(), 4000));
  }
  const criteria = input.criteria ?? (input.task ? extractAcceptanceCriteria(input.task.description) : null) ?? extractAcceptanceCriteria(input.prompt);
  if (criteria) parts.push('', '## Kryteria akceptacji', clip(criteria, 3000));
  return parts.join('\n');
}

export function buildGuardSpec(input: {
  settings: AgentGuardSettings;
  context: AgentRunContext;
  prompt: string;
  task?: { number: number; title: string; description: string; status?: string } | null;
}): RunGuardSpec {
  const { settings, context } = input;
  const criteria = typeof context['acceptanceCriteria'] === 'string' ? (context['acceptanceCriteria'] as string) : null;
  return {
    todoContinuation: { enabled: settings.todoContinuation.enabled && settings.todoContinuation.maxPerPrompt > 0, maxPerPrompt: settings.todoContinuation.maxPerPrompt },
    replyGuard: settings.replyGuard && isChatInvoked(context),
    reinject: {
      enabled: settings.reinjectAfterCompact,
      context: settings.reinjectAfterCompact ? reinjectContext({ prompt: input.prompt, task: input.task ?? null, criteria }) : '',
    },
  };
}

/** nothing to install (all guards off) */
export function guardsInactive(spec: RunGuardSpec): boolean {
  return !spec.todoContinuation.enabled && !spec.replyGuard && !spec.reinject.enabled;
}
