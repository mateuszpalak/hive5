import { approvalRisk, type ApprovalRiskInput } from './approval-risk.ts';
import { autonomyAllows, type AutonomyLevel } from './autonomy.ts';
import type { Id, IsoDate } from './domain.ts';
import { matchStopRule, type CustomStopRuleSpec, type StopRuleRef } from './stop-rules.ts';

/**
 * PLQ-428 "Always allow…": persistent permission rules created by a person from a tool
 * approval they are deciding. A rule auto-allows later calls of the same narrow shape (a Bash
 * command or command prefix, a file or directory inside the workspace, one MCP tool, one web
 * domain) for one agent or all agents of a project, and only for the runs the creator could
 * approve themselves. High-risk calls never match (`BUILTIN_PERMISSION_STOPS`).
 *
 * Everything here is pure: the server decides with `decideToolPermission`, the card shows the
 * proposals of `proposePermissionRules`. See agents/README.md "Permission rules".
 */

export type PermissionRuleKind = 'bash_exact' | 'bash_prefix' | 'edit_path' | 'write_path' | 'mcp_tool' | 'web_domain';
export const PERMISSION_RULE_KINDS = ['bash_exact', 'bash_prefix', 'edit_path', 'write_path', 'mcp_tool', 'web_domain'] as const satisfies readonly PermissionRuleKind[];

/** `agent`: this agent in this project (or in runs without a project); `project`: every agent of the project */
export type PermissionRuleScope = 'agent' | 'project';

export interface PermissionRuleSpec {
  kind: PermissionRuleKind;
  pattern: string;
  /**
   * PLQ-458 (D36): the project repository a file rule (`edit_path` / `write_path`) belongs to; null
   * = runs without a repository (the agent's own directory). Absent: not known (older servers),
   * the rule is then matched without a repository check. Other kinds never carry one.
   */
  repoId?: Id | null;
}

/** PLQ-458 (D36): rule kinds that are bound to one repository (paths are relative to its worktree) */
export const REPO_SCOPED_RULE_KINDS = ['edit_path', 'write_path'] as const satisfies readonly PermissionRuleKind[];

export function isRepoScopedRuleKind(kind: PermissionRuleKind): kind is (typeof REPO_SCOPED_RULE_KINDS)[number] {
  return kind === 'edit_path' || kind === 'write_path';
}

export interface AgentPermissionRule extends PermissionRuleSpec {
  id: Id;
  orgId: Id;
  /** null: every agent of `projectId` */
  agentId: Id | null;
  /** null: runs without a project (only with an `agentId`) */
  projectId: Id | null;
  scope: PermissionRuleScope;
  /** whose runs it auto-allows; null = everyone (only an admin creates such a rule) */
  appliesToUserId: Id | null;
  createdBy: Id | null;
  createdAt: IsoDate;
  sourceApprovalId: Id | null;
  /** PLQ-458: file rules only, see `PermissionRuleSpec.repoId` (null on other kinds) */
  repoId?: Id | null;
  useCount: number;
  lastUsedAt: IsoDate | null;
  /** filled by the API for lists */
  label?: string;
  agentName?: string | null;
  projectName?: string | null;
  createdByName?: string | null;
  appliesToName?: string | null;
  /** PLQ-458: the repository of a file rule (name and slug), filled by the API for lists */
  repoName?: string | null;
  repoSlug?: string | null;
}

export interface PermissionRuleProposal extends PermissionRuleSpec {
  /** stable id of the proposal inside one approval (`kind:pattern`) */
  key: string;
  /** short form of the rule: "npm test …", "src/**", "github/create_issue" */
  label: string;
  /** exactly what will be allowed without asking (Polish, one sentence) */
  allows: string;
}

/** GET /api/agents/approvals/:id/rule-options */
export type PermissionRuleOptions =
  | {
      eligible: true;
      /** narrowest first; the card preselects the first one */
      proposals: PermissionRuleProposal[];
      /** `project` only when the run belongs to a project */
      scopes: PermissionRuleScope[];
      /** an admin may make the rule apply to everyone's runs */
      canApplyToEveryone: boolean;
      /**
       * PLQ-458 (D36): the repository the run works in; a file rule made here applies only there.
       * null: the run works without a repository. Absent on servers before PLQ-458.
       */
      repo?: { id: Id; name: string; slug: string } | null;
    }
  | { eligible: false; reason: string };

/** A tool call as the permission layer sees it. */
export interface PermissionToolCall {
  kind: ApprovalRiskInput['kind'];
  tool: string | null;
  input: unknown;
  title?: string;
  detail?: string;
}

/** Where the call runs: the workspace root of the run (absolute), when known. */
export interface PermissionEnv {
  cwd: string | null;
  /**
   * PLQ-458 (D36): the project repository the workspace is a checkout of (null = no repository).
   * Absent: not known; file rules are then matched on the path only (callers that load rules per
   * repository, like the server, pass it so a rule of another repository never matches).
   */
  repoId?: Id | null;
  /** PLQ-458: the repository's name, used in the proposals' text */
  repoName?: string | null;
  /**
   * D58: the repository's configured default branch (besides main and master, which always count).
   * Absent: only main and master count.
   */
  defaultBranch?: string | null;
  /**
   * D58: the branch checked out in `cwd` when the check runs. Absent or null: not known; a push
   * without a destination (`git push`) then stops only when the call itself switched to the
   * default branch first.
   */
  currentBranch?: string | null;
}

export const MAX_RULE_PATTERN = 2000;

// ---- shell words ------------------------------------------------------------------------------

export type ShellUnsafeReason = 'empty' | 'compound' | 'substitution' | 'redirect' | 'expansion' | 'newline' | 'unterminated' | 'comment' | 'control';

export type ShellWords = { ok: true; argv: string[] } | { ok: false; reason: ShellUnsafeReason };

/**
 * Split a shell command into argv the way a POSIX shell would for a *simple* command, and refuse
 * everything else: lists and pipes (`;`, `&`, `&&`, `||`, `|`), subshells and groups (`(`, `)`,
 * `{`, `}`), command / process substitution (`$(…)`, backticks, `<(…)`), redirects (`<`, `>`),
 * parameter expansion (`$X`, `${X}`), comments, newlines and control characters. Quotes and
 * backslash escapes are resolved. Only commands that parse here can match a prefix rule.
 */
export function parseShellWords(command: string): ShellWords {
  const argv: string[] = [];
  let word = '';
  let inWord = false;
  let i = 0;
  const fail = (reason: ShellUnsafeReason): ShellWords => ({ ok: false, reason });
  const end = () => {
    if (inWord) argv.push(word);
    word = '';
    inWord = false;
  };
  while (i < command.length) {
    const c = command[i]!;
    const code = c.charCodeAt(0);
    if (c === '\n' || c === '\r') return fail('newline');
    if ((code < 0x20 && c !== '\t') || code === 0x7f) return fail('control');
    if (c === ' ' || c === '\t') {
      end();
      i += 1;
      continue;
    }
    if (c === "'") {
      const close = command.indexOf("'", i + 1);
      if (close < 0) return fail('unterminated');
      const body = command.slice(i + 1, close);
      if (/[\r\n]/.test(body)) return fail('newline');
      word += body;
      inWord = true;
      i = close + 1;
      continue;
    }
    if (c === '"') {
      i += 1;
      let closed = false;
      while (i < command.length) {
        const d = command[i]!;
        if (d === '"') {
          closed = true;
          i += 1;
          break;
        }
        if (d === '\n' || d === '\r') return fail('newline');
        if (d === '`') return fail('substitution');
        if (d === '$') return command[i + 1] === '(' ? fail('substitution') : fail('expansion');
        if (d === '\\') {
          const n = command[i + 1];
          if (n === undefined) return fail('unterminated');
          if (n === '\n' || n === '\r') return fail('newline');
          word += n === '"' || n === '\\' || n === '$' || n === '`' ? n : `\\${n}`;
          i += 2;
          continue;
        }
        word += d;
        i += 1;
      }
      if (!closed) return fail('unterminated');
      inWord = true;
      continue;
    }
    if (c === '\\') {
      const n = command[i + 1];
      if (n === undefined) return fail('unterminated');
      if (n === '\n' || n === '\r') return fail('newline');
      word += n;
      inWord = true;
      i += 2;
      continue;
    }
    if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')' || c === '{' || c === '}') return fail('compound');
    if (c === '<' || c === '>') return command[i + 1] === '(' ? fail('substitution') : fail('redirect');
    if (c === '`') return fail('substitution');
    if (c === '$') return command[i + 1] === '(' ? fail('substitution') : fail('expansion');
    if (c === '#' && !inWord) return fail('comment');
    word += c;
    inWord = true;
    i += 1;
  }
  end();
  return argv.length ? { ok: true, argv } : fail('empty');
}

/** a token a prefix rule may store (no spaces, quotes or shell syntax: the stored pattern is unambiguous) */
const SAFE_TOKEN = /^[A-Za-z0-9._/:@%+=,-]+$/;
const SUBCOMMAND = /^[A-Za-z0-9][A-Za-z0-9:._-]*$/;

/**
 * Programs whose arguments are code or another command (`bash -c`, `node -e`, `env X cmd`,
 * `xargs`, `find -exec`), that change identity, or that delete / move / signal: a prefix rule for
 * them would allow anything. They get the exact-command rule only.
 */
const NO_PREFIX_PROGRAMS = new Set([
  'sh',
  'bash',
  'zsh',
  'fish',
  'dash',
  'ksh',
  'csh',
  'tcsh',
  'pwsh',
  'powershell',
  'cmd',
  'node',
  'deno',
  'bun',
  'python',
  'python2',
  'python3',
  'ruby',
  'perl',
  'php',
  'lua',
  'osascript',
  'awk',
  'gawk',
  'sed',
  'jq',
  'eval',
  'exec',
  'source',
  '.',
  'env',
  'command',
  'builtin',
  'xargs',
  'nohup',
  'time',
  'timeout',
  'nice',
  'watch',
  'parallel',
  'find',
  'script',
  'sudo',
  'su',
  'doas',
  'chroot',
  'runuser',
  'ssh',
  'scp',
  'sftp',
  'rsync',
  'curl',
  'wget',
  'nc',
  'ncat',
  'telnet',
  'ftp',
  'rm',
  'rmdir',
  'mv',
  'dd',
  'chmod',
  'chown',
  'chgrp',
  'kill',
  'pkill',
  'killall',
  'shred',
  'truncate',
  'mkfs',
  'ln',
  'install',
  'crontab',
  'launchctl',
  'systemctl',
]);

/** Package runners whose second word runs a script or a package (`npm run x`, `npx x`): the prefix keeps the script name. */
const SCRIPT_RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'deno', 'uv', 'poetry', 'cargo', 'make', 'just', 'go']);
const RUN_WORDS = new Set(['run', 'run-script']);
/** Subcommands that install or run arbitrary packages, publish, push, or change configuration: exact command only. */
const NO_PREFIX_SUBCOMMANDS = new Set([
  'install',
  'i',
  'add',
  'remove',
  'rm',
  'uninstall',
  'publish',
  'unpublish',
  'push',
  'login',
  'logout',
  'config',
  'set',
  'delete',
  'reset',
  'clean',
  'exec',
  'x',
  'dlx',
  'eval',
  'shell',
  'ssh',
]);
/** Programs whose first argument is a command name (`git status`): a prefix always keeps it. */
const MULTIPLEXERS = new Set([
  ...SCRIPT_RUNNERS,
  'npx',
  'pnpx',
  'bunx',
  'git',
  'gh',
  'docker',
  'podman',
  'kubectl',
  'helm',
  'terraform',
  'aws',
  'gcloud',
  'az',
  'brew',
  'apt',
  'apt-get',
  'pip',
  'pip3',
  'composer',
  'mix',
  'dotnet',
  'gradle',
  'mvn',
  'rustup',
]);

/** The prefix words a `bash_prefix` rule would store for this argv, or null when only the exact command is safe. */
export function bashPrefixFor(argv: readonly string[]): string[] | null {
  const program = argv[0];
  if (!program || !SAFE_TOKEN.test(program) || program.includes('=') || program.startsWith('-')) return null;
  const base = program.split('/').at(-1) ?? program;
  if (NO_PREFIX_PROGRAMS.has(base) || NO_PREFIX_PROGRAMS.has(program)) return null;
  const sub = argv[1];
  if (MULTIPLEXERS.has(base)) {
    if (!sub || !SUBCOMMAND.test(sub) || NO_PREFIX_SUBCOMMANDS.has(sub)) return null;
    if (base === 'npx' || base === 'pnpx' || base === 'bunx') return [program, sub];
    if (RUN_WORDS.has(sub)) {
      const script = argv[2];
      return script && SUBCOMMAND.test(script) ? [program, sub, script] : null;
    }
    return [program, sub];
  }
  return [program];
}

function shellLabel(words: readonly string[]): string {
  return words.join(' ');
}

// ---- paths ------------------------------------------------------------------------------------

const WRITE_TOOL_KIND = { Write: 'write_path', Edit: 'edit_path', MultiEdit: 'edit_path', NotebookEdit: 'edit_path' } as const satisfies Record<string, 'edit_path' | 'write_path'>;

function writeKind(tool: string | null): 'edit_path' | 'write_path' | null {
  return tool && Object.hasOwn(WRITE_TOOL_KIND, tool) ? WRITE_TOOL_KIND[tool as keyof typeof WRITE_TOOL_KIND] : null;
}
/** tools each path rule allows (a write rule also allows edits of the same files) */
const PATH_RULE_TOOLS: Record<'edit_path' | 'write_path', readonly string[]> = { edit_path: ['Edit', 'MultiEdit', 'NotebookEdit'], write_path: ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'] };

/** files that hold secrets or steer tools and the repository: always asked */
const SENSITIVE_PATH =
  /(^|\/)(\.env(\.[\w-]+)?|\.envrc|\.npmrc|\.pypirc|\.netrc|\.git|\.ssh|\.aws|\.gnupg|\.claude|\.hive|\.github|\.husky|secrets?([\w.-]*)|credentials[\w.-]*|id_(rsa|ed25519|ecdsa|dsa)[\w.]*|[\w.-]*\.(pem|key|p12|pfx|keystore))(\/|$)/i;

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Normalise a POSIX path (resolve `.` / `..`, drop duplicate slashes). Null when `..` climbs above the start. */
function normalizeSegments(path: string): string[] | null {
  const out: string[] = [];
  for (const seg of path.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!out.length) return null;
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return out;
}

/** The call's file path relative to the workspace root, or null when it is outside (or cannot be told). */
export function workspaceRelativePath(filePath: string, env: PermissionEnv): string | null {
  if (!filePath || filePath.includes('\0') || filePath.includes('\\') || /[\r\n]/.test(filePath)) return null;
  if (filePath.startsWith('~')) return null;
  if (filePath.startsWith('/')) {
    if (!env.cwd || !env.cwd.startsWith('/')) return null;
    const root = normalizeSegments(env.cwd);
    const full = normalizeSegments(filePath);
    if (!root || !full || full.length <= root.length) return null;
    for (let i = 0; i < root.length; i += 1) if (root[i] !== full[i]) return null;
    return full.slice(root.length).join('/');
  }
  const rel = normalizeSegments(filePath);
  return rel && rel.length ? rel.join('/') : null;
}

/** the file of a write / edit call (stored approvals come back from the database with camelCased JSON keys) */
function callPath(call: PermissionToolCall): string {
  const rec = record(call.input);
  return str(rec['file_path']) || str(rec['filePath']) || str(rec['notebook_path']) || str(rec['notebookPath']);
}

const PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[^\0\\\r\n*?[\]{}]+?(\/\*\*)?$/;

function pathMatches(pattern: string, rel: string): boolean {
  if (pattern.endsWith('/**')) {
    const dir = pattern.slice(0, -3);
    return rel.startsWith(`${dir}/`);
  }
  return rel === pattern;
}

// ---- web --------------------------------------------------------------------------------------

/** second-level labels of common multi-label public suffixes (`co.uk`, `com.pl`): never widened to */
const SUFFIX_LABELS = new Set([
  'co',
  'com',
  'org',
  'net',
  'gov',
  'edu',
  'ac',
  'or',
  'ne',
  'go',
  'mil',
  'nom',
  'biz',
  'info',
  'waw',
  'krakow',
  'github',
  'gitlab',
  'vercel',
  'netlify',
  'herokuapp',
  'pages',
  'web',
  'firebaseapp',
  'appspot',
  'blogspot',
  'cloudfront',
  'amazonaws',
]);
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/;

/** The public host name of an http(s) URL, or null for anything else (IPs, localhost, credentials, other schemes). */
export function webHost(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!HOSTNAME.test(host)) return null;
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home|.*\.corp)$/.test(host)) return null;
  return host;
}

function domainMatches(pattern: string, host: string): boolean {
  if (pattern.startsWith('*.')) {
    const base = pattern.slice(2);
    return host === base || host.endsWith(`.${base}`);
  }
  return host === pattern;
}

/** The base a `*.` rule may widen to: the registrable-looking parent, never a public suffix. */
function widenDomain(host: string): string | null {
  const labels = host.split('.');
  const base = labels.length >= 3 ? labels.slice(1) : labels;
  if (base.length < 2) return null;
  if (base.length === 2 && SUFFIX_LABELS.has(base[0]!)) return null;
  return base.join('.');
}

// ---- MCP --------------------------------------------------------------------------------------

const MCP_TOOL = /^mcp__([A-Za-z0-9_.-]+?)__([A-Za-z0-9_.-]+)$/;

// ---- stops (always ask) -----------------------------------------------------------------------

/**
 * A reason why a call always needs a person, whatever rules or autonomy level exist. Built-in stops
 * come first; the stop rules of PLQ-434 (`STOP_RULES`, stop-rules.ts) are part of them, an
 * organisation's own stop rules are added with `permissionStopsWith`, and PLQ-430 (autonomy levels)
 * passes the same list: no level ever passes a stop. A check returns a reason, or a hit that also
 * names the stop rule (shown on the card).
 */
export interface PermissionStopHit {
  reason: string;
  stopRule?: StopRuleRef;
}

export type PermissionStopCheck = (call: PermissionToolCall, env: PermissionEnv) => string | PermissionStopHit | null;

const SHELL_NETWORK = /\b(curl|wget|ssh|scp|sftp|ftp|nc|ncat|telnet|rsync|git\s+push|gh|npm\s+publish|pnpm\s+publish|yarn\s+publish)\b/i;
const SHELL_SECRETS =
  /(\.env\b|\.envrc|\.npmrc|\.netrc|\.ssh\b|\.aws\b|id_(rsa|ed25519)|secret|token|passw(or)?d|credential|api[_-]?key|private[_-]?key|\bprintenv\b|\benv\b|\$\{?[A-Z0-9_]*(KEY|TOKEN|SECRET|PASSWORD)\b)/i;
const SHELL_PRIVILEGE = /(^|[\s;&|(])(sudo|su|doas|chroot)\s/;

/** PLQ-434: the built-in stop rules plus an organisation's / project's own */
export function stopRulesCheck(custom: readonly CustomStopRuleSpec[] = []): PermissionStopCheck {
  return (call, env) => {
    const rule = matchStopRule(call, env, custom);
    return rule ? { reason: `Stop rule: ${rule.label}; always needs a person's approval.`, stopRule: rule } : null;
  };
}

const REQUEST_STOP: PermissionStopCheck = (call) => (call.kind !== 'tool' || !call.tool ? "An agent's request for a decision always waits for a person." : null);

const OTHER_STOPS: readonly PermissionStopCheck[] = [
  (call) => (approvalRisk(call).level === 'high' ? 'High-risk operations (production, irreversible, several risk traits at once) always need approval.' : null),
  (call) => {
    if (call.tool !== 'Bash') return null;
    const cmd = str(record(call.input)['command']);
    if (SHELL_PRIVILEGE.test(cmd)) return 'Commands with elevated privileges always need approval.';
    if (SHELL_NETWORK.test(cmd) && SHELL_SECRETS.test(cmd)) return 'The command combines network access with secrets; it always needs approval.';
    return null;
  },
  (call, env) => {
    if (!writeKind(call.tool)) return null;
    const rel = workspaceRelativePath(callPath(call), env);
    if (rel === null) return "The file is outside the run's working directory; it always needs approval.";
    if (SENSITIVE_PATH.test(rel)) return 'Files with secrets and tool configuration always need approval.';
    return null;
  },
  (call) => {
    if (call.tool !== 'WebFetch') return null;
    return webHost(str(record(call.input)['url'])) ? null : 'Local addresses, IP addresses and anything other than http(s) always need approval.';
  },
];

/** The built-in stops with an organisation's own stop rules (PLQ-434). */
export function permissionStopsWith(custom: readonly CustomStopRuleSpec[]): readonly PermissionStopCheck[] {
  return [REQUEST_STOP, stopRulesCheck(custom), ...OTHER_STOPS];
}

export const BUILTIN_PERMISSION_STOPS: readonly PermissionStopCheck[] = permissionStopsWith([]);

/** The first stop the call hits (with the stop rule, when it was one). */
export function permissionStopHit(call: PermissionToolCall, env: PermissionEnv, stops: readonly PermissionStopCheck[] = BUILTIN_PERMISSION_STOPS): PermissionStopHit | null {
  for (const check of stops) {
    const hit = check(call, env);
    if (hit) return typeof hit === 'string' ? { reason: hit } : hit;
  }
  return null;
}

export function permissionStop(call: PermissionToolCall, env: PermissionEnv, stops: readonly PermissionStopCheck[] = BUILTIN_PERMISSION_STOPS): string | null {
  return permissionStopHit(call, env, stops)?.reason ?? null;
}

function unknownKind(kind: never): false {
  void kind;
  return false;
}

// ---- matching ---------------------------------------------------------------------------------

/** Does the rule cover this call? (Stops are checked separately, see `decideToolPermission`.) */
export function matchesPermissionRule(rule: PermissionRuleSpec, call: PermissionToolCall, env: PermissionEnv): boolean {
  if (call.kind !== 'tool' || !call.tool) return false;
  const input = record(call.input);
  switch (rule.kind) {
    case 'bash_exact':
      return call.tool === 'Bash' && str(input['command']).trim() === rule.pattern && rule.pattern.length > 0;
    case 'bash_prefix': {
      if (call.tool !== 'Bash') return false;
      const words = rule.pattern.split(' ');
      if (!words.length || words.some((w) => !SAFE_TOKEN.test(w))) return false;
      const parsed = parseShellWords(str(input['command']));
      if (!parsed.ok || parsed.argv.length < words.length) return false;
      return words.every((w, i) => parsed.argv[i] === w);
    }
    case 'edit_path':
    case 'write_path': {
      if (!PATH_RULE_TOOLS[rule.kind].includes(call.tool) || !PATH_PATTERN.test(rule.pattern)) return false;
      // PLQ-458 (D36): a file rule applies only in the worktree of its own repository
      if ((rule.repoId !== undefined || env.repoId !== undefined) && (rule.repoId ?? null) !== (env.repoId ?? null)) return false;
      const rel = workspaceRelativePath(callPath(call), env);
      return rel !== null && pathMatches(rule.pattern, rel);
    }
    case 'mcp_tool':
      return MCP_TOOL.test(rule.pattern) && call.tool === rule.pattern;
    case 'web_domain': {
      if (call.tool !== 'WebFetch') return false;
      const host = webHost(str(input['url']));
      return host !== null && domainMatches(rule.pattern, host);
    }
    default:
      return unknownKind(rule.kind);
  }
}

/**
 * What to do with a tool call that would ask a person. A stop always wins (the built-in stops plus
 * the stop rules of PLQ-434, passed as `stops`); then a permission rule (PLQ-428); then the run's
 * autonomy level (PLQ-430: Auto allows low-risk calls inside the workspace, Full everything that
 * passed the stops, `autonomy.ts`).
 */
export type ToolPermissionDecision<R extends PermissionRuleSpec = PermissionRuleSpec> =
  | { action: 'allow'; via: 'rule'; rule: R }
  | { action: 'allow'; via: 'autonomy'; level: Exclude<AutonomyLevel, 'ask'> }
  | { action: 'ask'; reason: 'stop'; stop: string; stopRule?: StopRuleRef }
  | { action: 'ask'; reason: 'no_rule' }
  /** PLQ-433 "Plan first": the run's plan is not approved yet; nothing with side effects runs */
  | { action: 'deny'; reason: 'planning' };

/**
 * The single decision point for a tool call that would ask: stops (always ask a person) →
 * plan-first planning (refused: read-only until the plan is approved, D35) → "Always allow"
 * rules → the autonomy level.
 */
export function decideToolPermission<R extends PermissionRuleSpec>(
  call: PermissionToolCall,
  rules: readonly R[],
  env: PermissionEnv,
  options: { stops?: readonly PermissionStopCheck[]; autonomy?: AutonomyLevel; planning?: boolean } = {},
): ToolPermissionDecision<R> {
  const hit = permissionStopHit(call, env, options.stops ?? BUILTIN_PERMISSION_STOPS);
  if (hit) return { action: 'ask', reason: 'stop', stop: hit.reason, ...(hit.stopRule ? { stopRule: hit.stopRule } : {}) };
  if (options.planning) return { action: 'deny', reason: 'planning' };
  const rule = rules.find((r) => matchesPermissionRule(r, call, env));
  if (rule) return { action: 'allow', via: 'rule', rule };
  const level = options.autonomy ?? 'ask';
  if (level !== 'ask' && autonomyAllows(level, call, env)) return { action: 'allow', via: 'autonomy', level };
  return { action: 'ask', reason: 'no_rule' };
}

// ---- proposals --------------------------------------------------------------------------------

function proposal(kind: PermissionRuleKind, pattern: string, label: string, allows: string): PermissionRuleProposal {
  return { key: `${kind}:${pattern}`, kind, pattern, label, allows };
}

const PATH_VERB: Record<'edit_path' | 'write_path', string> = { edit_path: 'edit', write_path: 'write and edit' };

/**
 * The rules a person may create from this call, narrowest first (at most one notch wider than the
 * exact call). Refuses calls that hit a stop and tools without a safe rule shape.
 */
export function proposePermissionRules(
  call: PermissionToolCall,
  env: PermissionEnv,
  stops: readonly PermissionStopCheck[] = BUILTIN_PERMISSION_STOPS,
): { ok: true; proposals: PermissionRuleProposal[] } | { ok: false; reason: string } {
  const stop = permissionStop(call, env, stops);
  if (stop) return { ok: false, reason: stop };
  const input = record(call.input);
  const tool = call.tool!;
  const out: PermissionRuleProposal[] = [];

  if (tool === 'Bash') {
    const command = str(input['command']).trim();
    if (!command || command.length > MAX_RULE_PATTERN) return { ok: false, reason: 'This command cannot be saved as a rule.' };
    out.push(proposal('bash_exact', command, command, `The agent will run exactly this command without asking: ${command}`));
    const parsed = parseShellWords(command);
    const prefix = parsed.ok ? bashPrefixFor(parsed.argv) : null;
    if (prefix) {
      const label = shellLabel(prefix);
      out.push(proposal('bash_prefix', label, `${label} …`, `The agent will run "${label}" with any arguments without asking, but not combined with other commands (;, &&, |, $(…), redirections).`));
    }
  } else if (writeKind(tool)) {
    const kind = writeKind(tool)!;
    const rel = workspaceRelativePath(callPath(call), env)!;
    if (rel.length > MAX_RULE_PATTERN || !PATH_PATTERN.test(rel)) return { ok: false, reason: 'This path cannot be saved as a rule.' };
    // PLQ-458 (D36): a file rule is bound to the run's repository
    const where = env.repoName ? `in repository ${env.repoName}` : 'in the working directory';
    const only = env.repoName ? ` Only in repository ${env.repoName}.` : '';
    out.push(proposal(kind, rel, rel, `The agent will be able to ${PATH_VERB[kind]} the file ${rel} ${where} without asking.`));
    const dir = rel.split('/').slice(0, -1).join('/');
    if (dir)
      out.push(
        proposal(
          kind,
          `${dir}/**`,
          `${dir}/**`,
          `The agent will be able to ${PATH_VERB[kind]} any file in the directory ${dir}/ (subdirectories included) without asking, except files with secrets.${only}`,
        ),
      );
  } else if (tool === 'WebFetch') {
    const host = webHost(str(input['url']))!;
    out.push(proposal('web_domain', host, host, `The agent will fetch pages from ${host} without asking (this domain only).`));
    const wide = widenDomain(host);
    if (wide) out.push(proposal('web_domain', `*.${wide}`, `*.${wide}`, `The agent will fetch pages from ${wide} and all its subdomains without asking.`));
  } else {
    const m = MCP_TOOL.exec(tool);
    if (!m) return { ok: false, reason: 'No rule can be saved for this tool; approval is one-time only.' };
    const label = `${m[1]}/${m[2]}`;
    out.push(proposal('mcp_tool', tool, label, `The agent will use the tool ${label} (with any arguments) without asking.`));
  }
  return { ok: true, proposals: out };
}

/** The short label of a stored rule (lists, the "allowed by a rule …" audit line). */
export function permissionRuleLabel(rule: PermissionRuleSpec): string {
  switch (rule.kind) {
    case 'bash_exact':
      return rule.pattern;
    case 'bash_prefix':
      return `${rule.pattern} …`;
    case 'edit_path':
    case 'write_path':
      return rule.pattern;
    case 'mcp_tool': {
      const m = MCP_TOOL.exec(rule.pattern);
      return m ? `${m[1]}/${m[2]}` : rule.pattern;
    }
    case 'web_domain':
      return rule.pattern;
    default: {
      const unknown: never = rule.kind;
      return String(unknown);
    }
  }
}

export const PERMISSION_RULE_KIND_LABEL = {
  bash_exact: 'Command (exact)',
  bash_prefix: 'Command with arguments',
  edit_path: 'Editing files',
  write_path: 'Writing and editing files',
  mcp_tool: 'Tool',
  web_domain: 'Pages from a domain',
} as const satisfies Record<PermissionRuleKind, string>;
