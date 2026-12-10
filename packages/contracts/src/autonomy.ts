import { approvalRisk } from './approval-risk.ts';
import type { Id, IsoDate } from './primitives.ts';
import { workspaceRelativePath, type PermissionEnv, type PermissionToolCall } from './permission-rules.ts';

export type AutonomyLevel = 'ask' | 'auto' | 'full';
export const AUTONOMY_LEVELS = ['ask', 'auto', 'full'] as const satisfies readonly AutonomyLevel[];

export type AutonomyScope = 'org' | 'project' | 'agent' | 'channel' | 'automation' | 'run';
export const AUTONOMY_SCOPES = ['org', 'project', 'agent', 'channel', 'automation', 'run'] as const satisfies readonly AutonomyScope[];
export const AUTONOMY_SCOPE_ORDER = ['run', 'automation', 'channel', 'agent', 'project', 'org'] as const satisfies readonly AutonomyScope[];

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

export const AUTONOMY_SCOPE_FROM = {
  org: 'from the organization',
  project: 'from project',
  agent: 'from the settings of agent',
  channel: 'from channel',
  automation: 'from automation',
  run: 'from this run',
} as const satisfies Record<AutonomyScope, string>;

export interface AutonomySetting {
  id: Id;
  orgId: Id;
  scope: AutonomyScope;
  scopeId: Id;
  userId: Id | null;
  level: AutonomyLevel;
  setBy: Id | null;
  setAt: IsoDate;
  scopeName?: string | null;
  setByName?: string | null;
}

export type AutonomyPlace = Partial<Record<AutonomyScope, Id | null>>;

export interface AutonomySource {
  scope: AutonomyScope;
  scopeId: Id;
  forEveryone: boolean;
  settingId: Id;
  scopeName?: string | null;
}

export type EffectiveAutonomy =
  { level: AutonomyLevel; reason: 'set'; source: AutonomySource } | { level: 'ask'; reason: 'default'; source: null } | { level: 'ask'; reason: 'untrusted'; source: null };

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
    const level: AutonomyLevel = scope === 'org' && s.level === 'full' ? 'auto' : s.level;
    return { level, reason: 'set', source: { scope, scopeId: s.scopeId, forEveryone: s.userId === null, settingId: s.id, ...(s.scopeName !== undefined ? { scopeName: s.scopeName } : {}) } };
  }
  return input.trusted ? { level: 'ask', reason: 'default', source: null } : { level: 'ask', reason: 'untrusted', source: null };
}

export function autonomyLabel(effective: EffectiveAutonomy): string {
  const level = AUTONOMY_LEVEL_LABEL[effective.level].label;
  if (effective.reason === 'untrusted') return `${level} · run not started by you`;
  if (!effective.source) return `${level} · default`;
  const from = AUTONOMY_SCOPE_FROM[effective.source.scope];
  const name = effective.source.scopeName;
  if (!name) return `${level} · ${from}`;
  return `${level} · ${from} ${effective.source.scope === 'channel' ? `#${name}` : name}`;
}

export function autonomyReason(level: Exclude<AutonomyLevel, 'ask'>): string {
  return `autonomy level ${AUTONOMY_LEVEL_LABEL[level].label}`;
}

const AUTO_DESTRUCTIVE =
  /(^|[\s;&|(])(rm|rmdir|unlink|mv|dd|shred|truncate|chmod|chown|chgrp|kill|pkill|killall|mkfs|crontab|launchctl|systemctl)(\s|$)|\bgit\s+(reset|clean|checkout|restore|rebase|push|stash\s+(drop|clear)|branch\s+-[dD]|tag\s+-d|filter-branch|update-ref|gc|prune)\b|\bfind\b[^\n]*\s-(delete|exec|execdir|ok)\b|\b(npm|pnpm|yarn)\s+(publish|unpublish|login|logout|config|cache\s+clean)\b/;
const AUTO_HIDDEN_CODE =
  /\$\(|`|<\(|\b(eval|exec|source)\b|(^|[\s;&|(])\.\s|\b(sh|bash|zsh|dash|ksh|fish)\s+(-\w*c|<)|\b(python[23]?|node|deno|bun|ruby|perl|php|lua|osascript)\s+-\w*[ce]\b|\bxargs\b/;
const SHELL_SPLIT = /[\s;&|()<>="']+/;

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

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
  if (call.tool === 'WebFetch') return false;
  return true;
}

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

export interface AutonomyView {
  effective: EffectiveAutonomy;
  label: string;
  settings: AutonomySetting[];
  editable: { scope: AutonomyScope; scopeId: Id; levels: AutonomyLevel[]; canSetForEveryone: boolean; personal: boolean } | null;
}

export interface AutonomyUpdate {
  scope: AutonomyScope;
  scopeId: Id;
  level: AutonomyLevel | null;
  forEveryone?: boolean;
}

export interface AutoDecisionEntry {
  approvalId: Id;
  runId: Id;
  agentId: Id;
  agentName: string;
  title: string;
  tool: string | null;
  decidedAt: IsoDate;
  via: 'rule' | 'autonomy';
  reason: string;
  level: Exclude<AutonomyLevel, 'ask'> | null;
  source: string | null;
  ruleId: Id | null;
  projectId: Id | null;
}

export interface AutoDecisionsResponse {
  entries: AutoDecisionEntry[];
  today: { count: number; since: IsoDate; timeZone: string };
}
