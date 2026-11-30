import { approvalRisk } from './approval-risk.ts';
import type { Id, IsoDate } from './domain.ts';
import { workspaceRelativePath, type PermissionEnv, type PermissionToolCall } from './permission-rules.ts';

/**
 * PLQ-430 autonomy levels: how much an agent may decide on its own when a tool call would ask a
 * person (agent permission mode "Ask first").
 *
 * - **Ask** — every call without a rule asks (the default, the behaviour before PLQ-430);
 * - **Auto** — low-risk calls inside the run's workspace are allowed; medium / high risk, deleting,
 *   hidden code (`bash -c`, `$(…)`) and paths outside the workspace ask;
 * - **Full** — everything is allowed except the stops (`BUILTIN_PERMISSION_STOPS` and the stop rules
 *   of PLQ-434), which no level ever bypasses.
 *
 * Overrides cascade org → project → agent → channel → automation → run: the narrowest scope with a
 * value wins. At each scope a person's own value beats the value an admin set for everyone. There
 * is no org-wide Full. Runs the person did not start themselves (webhook, event, untrusted agent
 * chain, someone else's automation) stay on Ask unless an admin set a level for that automation.
 * Everything here is pure; see agents/README.md "Autonomy levels" and D32.
 */

export type AutonomyLevel = 'ask' | 'auto' | 'full';
export const AUTONOMY_LEVELS = ['ask', 'auto', 'full'] as const satisfies readonly AutonomyLevel[];

export type AutonomyScope = 'org' | 'project' | 'agent' | 'channel' | 'automation' | 'run';
export const AUTONOMY_SCOPES = ['org', 'project', 'agent', 'channel', 'automation', 'run'] as const satisfies readonly AutonomyScope[];
/** narrowest first: the first scope with a value decides */
export const AUTONOMY_SCOPE_ORDER = ['run', 'automation', 'channel', 'agent', 'project', 'org'] as const satisfies readonly AutonomyScope[];

/** levels a scope may hold (no org-wide Full) */
export function autonomyLevelsFor(scope: AutonomyScope): readonly AutonomyLevel[] {
  return scope === 'org' ? ['ask', 'auto'] : AUTONOMY_LEVELS;
}

export const AUTONOMY_LEVEL_LABEL = {
  ask: { label: 'Ask', title: 'Ask about everything', description: 'The agent asks about every operation that has no "Always allow" rule.' },
  auto: {
    label: 'Auto',
    title: 'Decides small things on its own',
    description: 'Low-risk operations in the working directory go through without asking. Deletion, network, medium and high risk: it asks.',
  },
  full: {
    label: 'Full',
    title: 'Full autonomy',
    description:
      'The agent asks about nothing except the blocks: high risk, administrator privileges, secrets with network access, files outside the working directory and requests for a decision always wait for a person.',
  },
} as const satisfies Record<AutonomyLevel, { label: string; title: string; description: string }>;

/** "from project Hive5", "from channel #ops" … (the source of the effective level) */
export const AUTONOMY_SCOPE_FROM = {
  org: 'from the organization',
  project: 'from project',
  agent: 'from the settings of agent',
  channel: 'from channel',
  automation: 'from automation',
  run: 'from this run',
} as const satisfies Record<AutonomyScope, string>;

/** One stored value. `userId` null: an admin's value for everyone at that scope. */
export interface AutonomySetting {
  id: Id;
  orgId: Id;
  scope: AutonomyScope;
  /** the org / project / agent / channel / automation / run id */
  scopeId: Id;
  userId: Id | null;
  level: AutonomyLevel;
  setBy: Id | null;
  setAt: IsoDate;
  /** filled by the API for display */
  scopeName?: string | null;
  setByName?: string | null;
}

/** the scopes one run (or one place in the UI) belongs to */
export type AutonomyPlace = Partial<Record<AutonomyScope, Id | null>>;

export interface AutonomySource {
  scope: AutonomyScope;
  scopeId: Id;
  /** an admin's value for everyone (else the person's own) */
  forEveryone: boolean;
  settingId: Id;
  scopeName?: string | null;
}

export type EffectiveAutonomy =
  | { level: AutonomyLevel; reason: 'set'; source: AutonomySource }
  | { level: 'ask'; reason: 'default'; source: null }
  /** the run was not started by the person themselves (D25 scope limits) */
  | { level: 'ask'; reason: 'untrusted'; source: null };

/**
 * The level a run (or a place) gets. `trusted` = the acting person started the run themselves
 * (`autoApproveTools`); otherwise only an admin's value for the run's automation counts.
 */
export function resolveAutonomy(
  settings: readonly Pick<AutonomySetting, 'id' | 'scope' | 'scopeId' | 'userId' | 'level' | 'scopeName'>[],
  input: { userId: Id; place: AutonomyPlace; trusted: boolean },
): EffectiveAutonomy {
  const at = (scope: AutonomyScope) => {
    const id = input.place[scope];
    if (!id) return null;
    const here = settings.filter((s) => s.scope === scope && s.scopeId === id);
    if (!input.trusted) return scope === 'automation' ? (here.find((s) => s.userId === null) ?? null) : null;
    return here.find((s) => s.userId === input.userId) ?? here.find((s) => s.userId === null) ?? null;
  };
  for (const scope of AUTONOMY_SCOPE_ORDER) {
    const s = at(scope);
    if (!s || !(AUTONOMY_LEVELS as readonly string[]).includes(s.level)) continue;
    // defensive: an org-wide Full is never honoured, whatever the database holds
    const level: AutonomyLevel = scope === 'org' && s.level === 'full' ? 'auto' : s.level;
    return { level, reason: 'set', source: { scope, scopeId: s.scopeId, forEveryone: s.userId === null, settingId: s.id, ...(s.scopeName !== undefined ? { scopeName: s.scopeName } : {}) } };
  }
  return input.trusted ? { level: 'ask', reason: 'default', source: null } : { level: 'ask', reason: 'untrusted', source: null };
}

/** "Auto · from project Hive5" */
export function autonomyLabel(effective: EffectiveAutonomy): string {
  const level = AUTONOMY_LEVEL_LABEL[effective.level].label;
  if (effective.reason === 'untrusted') return `${level} · run not started by you`;
  if (!effective.source) return `${level} · default`;
  const from = AUTONOMY_SCOPE_FROM[effective.source.scope];
  const name = effective.source.scopeName;
  if (!name) return `${level} · ${from}`;
  return `${level} · ${from} ${effective.source.scope === 'channel' ? `#${name}` : name}`;
}

/** reason recorded on every call a level allowed ("autonomy level Auto") */
export function autonomyReason(level: Exclude<AutonomyLevel, 'ask'>): string {
  return `autonomy level ${AUTONOMY_LEVEL_LABEL[level].label}`;
}

// ---- what Auto allows ---------------------------------------------------------------------------

/** deleting, moving, signalling or rewriting history: always asked at Auto */
const AUTO_DESTRUCTIVE =
  /(^|[\s;&|(])(rm|rmdir|unlink|mv|dd|shred|truncate|chmod|chown|chgrp|kill|pkill|killall|mkfs|crontab|launchctl|systemctl)(\s|$)|\bgit\s+(reset|clean|checkout|restore|rebase|push|stash\s+(drop|clear)|branch\s+-[dD]|tag\s+-d|filter-branch|update-ref|gc|prune)\b|\bfind\b[^\n]*\s-(delete|exec|execdir|ok)\b|\b(npm|pnpm|yarn)\s+(publish|unpublish|login|logout|config|cache\s+clean)\b/;
/** code the risk rules cannot see into: another shell / interpreter, substitution, eval */
const AUTO_HIDDEN_CODE =
  /\$\(|`|<\(|\b(eval|exec|source)\b|(^|[\s;&|(])\.\s|\b(sh|bash|zsh|dash|ksh|fish)\s+(-\w*c|<)|\b(python[23]?|node|deno|bun|ruby|perl|php|lua|osascript)\s+-\w*[ce]\b|\bxargs\b/;
const SHELL_SPLIT = /[\s;&|()<>="']+/;

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** Every path-looking word of the command stays inside the workspace (no `~`, no `..`, absolute only under the root). */
export function shellStaysInWorkspace(command: string, env: PermissionEnv): boolean {
  for (const word of command.split(SHELL_SPLIT)) {
    if (!word) continue;
    if (word.startsWith('~')) return false;
    if (/(^|\/)\.\.(\/|$)/.test(word)) return false;
    if (word.startsWith('/') && workspaceRelativePath(word, env) === null && !isDevNull(word)) return false;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(word)) return false;
  }
  return true;
}

function isDevNull(word: string): boolean {
  return word === '/dev/null';
}

/**
 * Does Auto allow this call? Only after the stops passed (`decideToolPermission` checks them first).
 * Low risk only; Bash additionally stays inside the workspace, deletes nothing and hides no code.
 */
export function autoLevelAllows(call: PermissionToolCall, env: PermissionEnv): boolean {
  if (call.kind !== 'tool' || !call.tool) return false;
  if (approvalRisk(call).level !== 'low') return false;
  if (call.tool === 'Bash') {
    const input = call.input && typeof call.input === 'object' ? (call.input as Record<string, unknown>) : {};
    const cmd = str(input['command']);
    if (!cmd.trim() || /[\r\n]/.test(cmd.trim())) return false;
    if (AUTO_DESTRUCTIVE.test(cmd) || AUTO_HIDDEN_CODE.test(cmd)) return false;
    return shellStaysInWorkspace(cmd, env);
  }
  // web pages always leave the company (`external` → medium risk); kept explicit
  if (call.tool === 'WebFetch') return false;
  return true;
}

/** Does this level allow the call (stops already checked)? */
export function autonomyAllows(level: AutonomyLevel, call: PermissionToolCall, env: PermissionEnv): boolean {
  switch (level) {
    case 'ask':
      return false;
    case 'auto':
      return autoLevelAllows(call, env);
    case 'full':
      return call.kind === 'tool' && Boolean(call.tool);
    default: {
      const unknown: never = level;
      void unknown;
      return false;
    }
  }
}

// ---- API shapes ---------------------------------------------------------------------------------

/** GET /api/agents/autonomy?agentId&projectId&channelId&runId&automationId */
export interface AutonomyView {
  effective: EffectiveAutonomy;
  /** "Auto · from project Hive5" */
  label: string;
  /** the values that concern the viewer at each scope of this place (own and for everyone) */
  settings: AutonomySetting[];
  /** what the viewer may set at the narrowest scope of the place */
  editable: { scope: AutonomyScope; scopeId: Id; levels: AutonomyLevel[]; canSetForEveryone: boolean; personal: boolean } | null;
}

/** PUT /api/agents/autonomy — `level: null` removes the value (inherit) */
export interface AutonomyUpdate {
  scope: AutonomyScope;
  scopeId: Id;
  level: AutonomyLevel | null;
  /** admins: the value for everyone (else the viewer's own) */
  forEveryone?: boolean;
}

/** One row of "What Hive5 decided for you": a tool call allowed without asking. */
export interface AutoDecisionEntry {
  approvalId: Id;
  runId: Id;
  agentId: Id;
  agentName: string;
  title: string;
  tool: string | null;
  decidedAt: IsoDate;
  /** `rule`: an "Always allow" rule · `autonomy`: a level */
  via: 'rule' | 'autonomy';
  /** "npm test …" or "autonomy level Auto" */
  reason: string;
  level: Exclude<AutonomyLevel, 'ask'> | null;
  /** where the level came from ("from project Hive5") */
  source: string | null;
  ruleId: Id | null;
  projectId: Id | null;
}

/** GET /api/agents/autonomy/decisions */
export interface AutoDecisionsResponse {
  entries: AutoDecisionEntry[];
  /** today in the viewer's time zone */
  today: { count: number; since: IsoDate; timeZone: string };
}
