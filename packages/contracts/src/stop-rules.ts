import type { Id, IsoDate } from './domain.ts';
import type { PermissionEnv, PermissionToolCall } from './permission-rules.ts';
import { analyzeShellCommand, patternWords, shellProgramName, type ShellAnalysis, type ShellCommand } from './shell-analysis.ts';

/**
 * PLQ-434 "Stop rules": commands that always stop and wait for a person, whatever else
 * would allow them: an "Always allow…" rule (PLQ-428), an autonomy level (PLQ-430) or the
 * agent's "full access" mode. Built-in rules can't be switched off; admins add their own
 * patterns for the organisation or one project (`CustomStopRuleSpec`).
 *
 * Detection works on the commands a shell would really run (`analyzeShellCommand`): `sudo`, env
 * prefixes, `bash -c "…"`, chains and pipelines, subshells and substitutions. Any command of the
 * call that matches stops the whole call. Everything here is pure; the server stores the match on
 * the approval (`AgentApproval.stopRule`) so the card can name it.
 */

export type BuiltinStopRuleId =
  | 'git_force_push'
  | 'git_push_delete'
  | 'git_reset_hard'
  | 'git_clean'
  | 'git_branch_delete_protected'
  | 'git_history_rewrite'
  | 'rm_recursive'
  | 'destructive_sql'
  | 'prod_migration'
  | 'kubectl_delete'
  | 'infra_apply'
  | 'package_publish'
  | 'chmod_recursive'
  | 'remote_code'
  | 'disk_wipe'
  | 'unreadable_command';

/** What the card and the lists show about a rule (built-in or custom). */
export interface StopRuleInfo {
  id: string;
  label: string;
  description: string;
  builtin: boolean;
  examples?: string[];
}

/** The rule a call stopped on (stored on the approval). */
export type StopRuleRef = Omit<StopRuleInfo, 'examples'>;

/** An admin-defined stop rule: program name followed by words that must appear in order (`*` = any text). */
export interface CustomStopRuleSpec {
  id: string;
  label: string;
  pattern: string;
  description?: string | null;
}

/** A stored custom stop rule (Settings › Stop rules). */
export interface AgentStopRule extends CustomStopRuleSpec {
  orgId: Id;
  /** null: every project of the organisation (and runs without a project) */
  projectId: Id | null;
  description: string | null;
  createdBy: Id | null;
  createdAt: IsoDate;
  projectName?: string | null;
  createdByName?: string | null;
}

/** GET /api/agents/stop-rules */
export interface StopRulesListing {
  builtin: StopRuleInfo[];
  custom: AgentStopRule[];
  /** the viewer may add and remove custom rules (admins) */
  canManage: boolean;
}

export interface StopRule {
  readonly id: BuiltinStopRuleId;
  readonly label: string;
  readonly description: string;
  readonly examples: readonly string[];
  readonly matchCommand?: (cmd: ShellCommand, env: PermissionEnv) => boolean;
  readonly matchAnalysis?: (analysis: ShellAnalysis) => boolean;
  /** non-shell tools (database MCP tools) */
  readonly matchTool?: (call: PermissionToolCall) => boolean;
}

// ---- helpers ----------------------------------------------------------------------------------

const prog = (cmd: ShellCommand): string => shellProgramName(cmd.argv[0] ?? '');

/** a short-option cluster (`-rf`, `-uf`) */
const SHORT = /^-[A-Za-z0-9]+$/;

function hasFlag(args: readonly string[], short: string | null, longs: readonly string[]): boolean {
  for (const a of args) {
    if (a === '--') return false;
    if (a.startsWith('--')) {
      if (longs.some((l) => a === l || a.startsWith(`${l}=`))) return true;
    } else if (short && SHORT.test(a) && a.slice(1).includes(short)) return true;
  }
  return false;
}

function positional(args: readonly string[]): string[] {
  const out: string[] = [];
  let ended = false;
  for (const a of args) {
    if (!ended && a === '--') {
      ended = true;
      continue;
    }
    if (ended || !a.startsWith('-') || a === '-') out.push(a);
  }
  return out;
}

const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--exec-path']);

/** `git [global options] <sub> <args>` */
function git(cmd: ShellCommand): { sub: string; args: readonly string[] } | null {
  if (prog(cmd) !== 'git') return null;
  let i = 1;
  while (i < cmd.argv.length) {
    const a = cmd.argv[i]!;
    if (GIT_VALUE_OPTS.has(a)) i += 2;
    else if (a.startsWith('-')) i += 1;
    else break;
  }
  const sub = cmd.argv[i];
  return sub ? { sub: sub.toLowerCase(), args: cmd.argv.slice(i + 1) } : null;
}

/** first non-option word after `start`, skipping the values of `withValue` options */
function subcommand(argv: readonly string[], start: number, withValue: ReadonlySet<string> = new Set()): { sub: string; at: number } | null {
  let i = start;
  while (i < argv.length) {
    const a = argv[i]!;
    if (withValue.has(a)) i += 2;
    else if (a.startsWith('-')) i += 1;
    else return { sub: a.toLowerCase(), at: i };
  }
  return null;
}

const PROTECTED_BRANCH = /^(refs\/heads\/|origin\/)?(main|master|trunk|develop|development|production|prod|stable|live|release(\/.*)?|releases\/.*)$/i;

const ROOTISH =
  /^(\/+|\/+\*|\/+\.\*?|~[^/]*\/?|~[^/]*\/\*|\$\{?HOME\}?\/?|\$\{?HOME\}?\/\*|\/(bin|boot|dev|etc|home|lib|lib64|opt|proc|root|sbin|srv|sys|usr|var|Users|System|Library|Applications|private|Volumes)\/?\*?)$/;

function normalizePath(p: string): string {
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return `/${out.join('/')}`;
}

function insideCwd(target: string, cwd: string | null): boolean {
  if (!cwd || !cwd.startsWith('/')) return false;
  const root = normalizePath(cwd);
  const full = normalizePath(target);
  return full !== root && full.startsWith(`${root}/`);
}

/** a target of a recursive delete / permission change that reaches beyond the workspace */
function dangerousTarget(t: string, env: PermissionEnv): boolean {
  if (ROOTISH.test(t)) return true;
  if (t === '.' || t === './' || t === '..' || t.startsWith('../') || t.includes('/../') || t.endsWith('/..')) return true;
  if (t.startsWith('~') || t.startsWith('$')) return true;
  if (/[*?[]/.test(t)) return true;
  if (t.startsWith('/')) return !insideCwd(t, env.cwd);
  return false;
}

const DOWNLOADERS = new Set(['curl', 'wget', 'fetch', 'http', 'https', 'xh', 'aria2c', 'lwp-request', 'get', 'invoke-webrequest', 'iwr', 'irm', 'invoke-restmethod']);
const CODE_RUNNERS = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'mksh',
  'ash',
  'fish',
  'csh',
  'tcsh',
  'busybox',
  'python',
  'python2',
  'python3',
  'node',
  'nodejs',
  'deno',
  'bun',
  'perl',
  'ruby',
  'php',
  'pwsh',
  'powershell',
  'iex',
  'invoke-expression',
  'eval',
  'source',
  '.',
  'osascript',
]);

function fetchesOrDecodes(cmd: ShellCommand): boolean {
  const p = prog(cmd);
  if (DOWNLOADERS.has(p)) return true;
  if (p === 'base64' || p === 'gbase64') return hasFlag(cmd.argv.slice(1), 'd', ['--decode']) || cmd.argv.includes('-D');
  if (p === 'xxd') return hasFlag(cmd.argv.slice(1), 'r', ['--revert']);
  if (p === 'openssl') return cmd.argv.some((a) => a === 'base64' || a === 'enc') && cmd.argv.includes('-d');
  return false;
}

const SQL_CLIENTS = new Set([
  'psql',
  'pgcli',
  'mysql',
  'mariadb',
  'mycli',
  'sqlite3',
  'sqlite',
  'litecli',
  'duckdb',
  'sqlcmd',
  'clickhouse',
  'clickhouse-client',
  'cockroach',
  'cqlsh',
  'snowsql',
  'bq',
  'usql',
  'mongosh',
  'mongo',
  'redis-cli',
  'prisma',
  'supabase',
  'turso',
  'wrangler',
  'rails',
  'pscale',
  'neonctl',
  'trino',
  'presto',
]);

const DESTRUCTIVE_SQL =
  /\b(drop\s+(table|database|schema|view|materialized\s+view|index|sequence|user|role|owned|type|function|extension|collection|keyspace)\b|truncate\b(?!\s*-)|delete\s+from\s+[\w."`[\]]+\s*(;|$|\)|'|")|alter\s+table\s+[\w."`[\]]+\s+drop\b|update\s+[\w."`[\]]+\s+set\s+(?:(?!\bwhere\b)[^;])*(;|$)|dropDatabase\s*\(|\.drop\s*\(\s*\)|\bflushall\b|\bflushdb\b)/i;

const DB_TOOL = /(postgres|pg|mysql|maria|sqlite|supabase|database|\bdb\b|_db|db_|sql|neon|planetscale|\bd1\b|clickhouse|bigquery|snowflake|mongo|redis|turso|prisma)/i;

function commandText(cmd: ShellCommand): string {
  return [...cmd.argv, cmd.stdin ?? '', ...cmd.pipeFrom.flatMap((c) => [...c.argv, c.stdin ?? ''])].join(' ');
}

function flatten(v: unknown, depth = 0): string {
  if (depth > 4 || v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map((x) => flatten(x, depth + 1)).join('\n');
  if (typeof v === 'object')
    return Object.values(v as Record<string, unknown>)
      .map((x) => flatten(x, depth + 1))
      .join('\n');
  return '';
}

const PROD_VALUE = /^(prod|production|prd|live)$/i;
const ENV_NAME_VARS =
  /^(NODE_ENV|RAILS_ENV|RACK_ENV|APP_ENV|ENV|ENVIRONMENT|STAGE|DEPLOY_ENV|MIX_ENV|FLASK_ENV|DJANGO_ENV|SPRING_PROFILES_ACTIVE|ASPNETCORE_ENVIRONMENT|DOTNET_ENVIRONMENT|KNEX_ENV|SEQUELIZE_ENV|TARGET_ENV)$/;
const URL_VARS = /(DATABASE_URL|DB_URL|_DSN|DB_HOST|PGHOST|DATABASE_HOST|DIRECT_URL)$/;
const ENV_OPTS = /^--?(env|environment|stage|profile|e|settings|config|url|database|database-url|db-url|connection|target)$/;

/** the call is aimed at production: env variables, `--env production`, `RAILS_ENV=production` arguments, prod env files */
function targetsProduction(cmd: ShellCommand): boolean {
  for (const [k, v] of Object.entries(cmd.env)) {
    if (ENV_NAME_VARS.test(k) && PROD_VALUE.test(v)) return true;
    if (k === 'DJANGO_SETTINGS_MODULE' && /prod/i.test(v)) return true;
    if (URL_VARS.test(k) && /prod/i.test(v)) return true;
    if (k === 'DOTENV_FILES' && /prod/i.test(v)) return true;
  }
  const args = cmd.argv.slice(1);
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]!;
    if (a === '--prod' || a === '--production') return true;
    const eq = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(a);
    if (eq && ENV_NAME_VARS.test(eq[1]!) && PROD_VALUE.test(eq[2]!)) return true;
    const opt = /^(--?[A-Za-z-]+)=(.*)$/.exec(a);
    if (opt && ENV_OPTS.test(opt[1]!) && /prod/i.test(opt[2]!)) return true;
    if (ENV_OPTS.test(a) && /prod/i.test(args[i + 1] ?? '')) return true;
    if (/\.env\.(prod|production)\b/i.test(a)) return true;
  }
  return false;
}

const MIGRATION_WORD = /(^|[:._-])(migrat\w*|db:migrate\S*|db:rollback|db:push|ecto\.migrate|ecto\.rollback)/i;
const MIGRATION_TOOLS = new Set([
  'alembic',
  'flyway',
  'liquibase',
  'dbmate',
  'goose',
  'migrate',
  'sqlx',
  'diesel',
  'atlas',
  'sqitch',
  'knex',
  'sequelize',
  'sequelize-cli',
  'typeorm',
  'drizzle-kit',
  'node-pg-migrate',
  'prisma',
]);
const MIGRATION_ACTIONS = /^(up|upgrade|downgrade|migrate|update|apply|deploy|run|push|rollback|redo|down)$/i;

function isMigration(cmd: ShellCommand): boolean {
  const p = prog(cmd);
  const args = cmd.argv.slice(1);
  if (args.some((a) => !a.startsWith('-') && MIGRATION_WORD.test(a))) return true;
  if (MIGRATION_WORD.test(p)) return true;
  return MIGRATION_TOOLS.has(p) && args.some((a) => MIGRATION_ACTIONS.test(a));
}

/** migrations that only ever run against a deployed database */
function alwaysProductionMigration(cmd: ShellCommand): boolean {
  const p = prog(cmd);
  const words = positional(cmd.argv.slice(1)).map((w) => w.toLowerCase());
  if (p === 'prisma' && words[0] === 'migrate' && words[1] === 'deploy') return true;
  if (p === 'php' && words[0] === 'artisan' && /^migrate/.test(words[1] ?? '') && cmd.argv.includes('--force')) return true;
  if (p === 'artisan' && /^migrate/.test(words[0] ?? '') && cmd.argv.includes('--force')) return true;
  if (p === 'supabase' && words[0] === 'db' && words[1] === 'push') return true;
  return false;
}

const DESTRUCTIVE_DB_TASK = /^(db:drop|db:reset|db:purge|db:schema:load|db:structure:load|db:migrate:reset|db:setup|ecto\.drop|ecto\.reset|schema:drop|db:drop:all)$/i;

function destructiveDbCommand(cmd: ShellCommand): boolean {
  const p = prog(cmd);
  const args = cmd.argv.slice(1);
  const words = positional(args).map((w) => w.toLowerCase());
  if (p === 'dropdb' || p === 'dropuser') return true;
  if (p === 'mysqladmin' && words.includes('drop')) return true;
  if (p === 'prisma' && words[0] === 'migrate' && words[1] === 'reset') return true;
  if (p === 'prisma' && words[0] === 'db' && words[1] === 'push' && (args.includes('--force-reset') || args.includes('--accept-data-loss'))) return true;
  if (p === 'supabase' && words[0] === 'db' && words[1] === 'reset') return true;
  if (p === 'flyway' && words.includes('clean')) return true;
  if (p === 'drizzle-kit' && words[0] === 'drop') return true;
  if (p === 'sequelize' || p === 'sequelize-cli') return words.some((w) => w === 'db:drop');
  if (p === 'typeorm' && words.includes('schema:drop')) return true;
  if ((p === 'python' || p === 'python3') && words[0]?.endsWith('manage.py') && (words[1] === 'flush' || words[1] === 'reset_db')) return true;
  if (p === 'redis-cli' && words.some((w) => w === 'flushall' || w === 'flushdb')) return true;
  return words.some((w) => DESTRUCTIVE_DB_TASK.test(w));
}

function sqlMatch(cmd: ShellCommand): boolean {
  if (destructiveDbCommand(cmd)) return true;
  const clients = [cmd, ...cmd.pipeFrom];
  if (!clients.some((c) => SQL_CLIENTS.has(prog(c)))) return false;
  return DESTRUCTIVE_SQL.test(commandText(cmd));
}

/** a numeric or symbolic mode that makes files writable by everyone */
function worldWritable(mode: string): boolean {
  if (/^[0-7]{3,4}$/.test(mode)) return [2, 3, 6, 7].includes(Number(mode.at(-1)));
  return mode.split(',').some((part) => {
    const m = /^([ugoa]*)([+=])([rwxXst]*)$/.exec(part);
    return Boolean(m && m[3]!.includes('w') && (m[1] === '' || m[1]!.includes('a') || m[1]!.includes('o')));
  });
}

const INFRA: Record<string, { skip: ReadonlySet<string>; subs: readonly string[] }> = {
  terraform: { skip: new Set(), subs: ['apply', 'destroy'] },
  tofu: { skip: new Set(), subs: ['apply', 'destroy'] },
  terragrunt: { skip: new Set(), subs: ['apply', 'destroy', 'run-all', 'run'] },
  pulumi: { skip: new Set(['-s', '--stack', '-C', '--cwd']), subs: ['up', 'update', 'destroy'] },
  cdk: { skip: new Set(['-a', '--app', '--profile']), subs: ['deploy', 'destroy'] },
};

const KUBECTL_VALUE = new Set(['-n', '--namespace', '--context', '--cluster', '--kubeconfig', '-s', '--server', '--user', '--token', '--as', '--as-group', '--request-timeout', '-v']);

const PUBLISHERS: Record<string, readonly string[][]> = {
  npm: [['publish'], ['unpublish']],
  pnpm: [['publish']],
  yarn: [['publish'], ['npm', 'publish']],
  bun: [['publish']],
  cargo: [['publish']],
  gem: [['push']],
  twine: [['upload']],
  poetry: [['publish']],
  uv: [['publish']],
  deno: [['publish']],
  jsr: [['publish']],
  vsce: [['publish']],
  ovsx: [['publish']],
  changeset: [['publish']],
  dotnet: [['nuget', 'push']],
  flit: [['publish']],
  hatch: [['publish']],
};

// ---- the registry -----------------------------------------------------------------------------

export const STOP_RULES: readonly StopRule[] = [
  {
    id: 'git_force_push',
    label: 'Forced push (git push --force)',
    description: 'Overwrites the branch history on the server; other people\'s changes can be lost. Also covers --force-with-lease, -f, --mirror and refspecs with "+" (e.g. +main).',
    examples: ['git push --force origin main', 'git push -f', 'git push origin +main', 'git push --force-with-lease'],
    matchCommand: (cmd) => {
      const g = git(cmd);
      if (!g || g.sub !== 'push') return false;
      if (hasFlag(g.args, 'f', ['--force', '--force-with-lease', '--force-if-includes', '--mirror'])) return true;
      return positional(g.args).some((a) => a.startsWith('+'));
    },
  },
  {
    id: 'git_push_delete',
    label: 'Deleting a branch on the server (git push --delete)',
    description: 'Deletes a branch or tag in the remote repository (--delete, -d, ":branch", --prune).',
    examples: ['git push origin --delete main', 'git push origin :release'],
    matchCommand: (cmd) => {
      const g = git(cmd);
      if (!g || g.sub !== 'push') return false;
      if (hasFlag(g.args, 'd', ['--delete', '--prune'])) return true;
      return positional(g.args).some((a) => a.startsWith(':') && a.length > 1);
    },
  },
  {
    id: 'git_reset_hard',
    label: 'Hard reset (git reset --hard)',
    description: 'Irreversibly discards uncommitted changes in the working directory.',
    examples: ['git reset --hard', 'git reset --hard origin/main'],
    matchCommand: (cmd) => {
      const g = git(cmd);
      return Boolean(g && g.sub === 'reset' && hasFlag(g.args, null, ['--hard']));
    },
  },
  {
    id: 'git_clean',
    label: 'Deleting untracked files (git clean -f)',
    description: 'Deletes files outside git (e.g. -fdx also removes ignored ones: .env, local databases, dependencies).',
    examples: ['git clean -fdx', 'git clean -f -d'],
    matchCommand: (cmd) => {
      const g = git(cmd);
      if (!g || g.sub !== 'clean') return false;
      if (hasFlag(g.args, 'n', ['--dry-run'])) return false;
      return hasFlag(g.args, 'f', ['--force']);
    },
  },
  {
    id: 'git_branch_delete_protected',
    label: 'Deleting a protected branch (git branch -D main)',
    description: 'Deletes the main, master, develop, release/… or a production branch locally.',
    examples: ['git branch -D main', 'git branch --delete --force master'],
    matchCommand: (cmd) => {
      const g = git(cmd);
      if (!g) return false;
      if (g.sub === 'update-ref' && hasFlag(g.args, 'd', ['--delete'])) return positional(g.args).some((b) => PROTECTED_BRANCH.test(b));
      if (g.sub !== 'branch') return false;
      if (!hasFlag(g.args, 'D', []) && !hasFlag(g.args, 'd', ['--delete'])) return false;
      return positional(g.args).some((b) => PROTECTED_BRANCH.test(b));
    },
  },
  {
    id: 'git_history_rewrite',
    label: 'Rewriting repository history (git filter-branch)',
    description: 'Changes every commit of the repository (filter-branch, filter-repo).',
    examples: ['git filter-branch --tree-filter …', 'git filter-repo --path secrets'],
    matchCommand: (cmd) => {
      const g = git(cmd);
      return Boolean(g && (g.sub === 'filter-branch' || g.sub === 'filter-repo'));
    },
  },
  {
    id: 'rm_recursive',
    label: 'Recursive deletion (rm -rf)',
    description: 'Deletes directories without a trash: rm -rf always, rm -r outside the working directory, on /, ~ or a pattern with *.',
    examples: ['rm -rf node_modules', 'rm -r ~/projekt', 'sudo rm -rf /', 'find . -delete'],
    matchCommand: (cmd, env) => {
      const p = prog(cmd);
      const args = cmd.argv.slice(1);
      if (p === 'rimraf' || p === 'del-cli' || p === 'trash-empty') return true;
      if (p !== 'rm') return false;
      if (hasFlag(args, null, ['--no-preserve-root'])) return true;
      const recursive = hasFlag(args, 'r', ['--recursive']) || hasFlag(args, 'R', []);
      const force = hasFlag(args, 'f', ['--force']);
      const targets = positional(args);
      if (recursive && force) return true;
      if (recursive && targets.some((t) => dangerousTarget(t, env))) return true;
      return targets.some((t) => ROOTISH.test(t));
    },
  },
  {
    id: 'destructive_sql',
    label: 'Destructive database command (DROP / TRUNCATE)',
    description: 'DROP, TRUNCATE, DELETE or UPDATE without WHERE, resetting or deleting a database (psql, mysql, prisma migrate reset, rails db:drop, MCP database tools).',
    examples: ['psql -c "DROP TABLE users"', 'echo "TRUNCATE orders" | mysql shop', 'npx prisma migrate reset', 'rails db:drop'],
    matchCommand: (cmd) => sqlMatch(cmd),
    matchTool: (call) => Boolean(call.tool && DB_TOOL.test(call.tool) && DESTRUCTIVE_SQL.test(flatten(call.input).slice(0, 50_000))),
  },
  {
    id: 'prod_migration',
    label: 'Database migration on production',
    description: 'Migrations run against the production environment (NODE_ENV / RAILS_ENV=production, --env production, prisma migrate deploy, supabase db push, artisan migrate --force).',
    examples: ['npx prisma migrate deploy', 'NODE_ENV=production npm run migrate', 'knex migrate:latest --env production', 'rails db:migrate RAILS_ENV=production'],
    matchCommand: (cmd) => alwaysProductionMigration(cmd) || (isMigration(cmd) && targetsProduction(cmd)),
  },
  {
    id: 'kubectl_delete',
    label: 'Deleting Kubernetes resources (kubectl delete)',
    description: 'kubectl / oc delete, helm uninstall: removes running cluster resources.',
    examples: ['kubectl delete pod api-0', 'kubectl -n prod delete deployment web', 'helm uninstall api'],
    matchCommand: (cmd) => {
      const p = prog(cmd);
      if (p === 'kubectl' || p === 'oc' || p.endsWith('.kubectl')) return subcommand(cmd.argv, 1, KUBECTL_VALUE)?.sub === 'delete';
      if (p === 'helm') return ['uninstall', 'delete', 'del', 'un'].includes(subcommand(cmd.argv, 1, KUBECTL_VALUE)?.sub ?? '');
      return false;
    },
  },
  {
    id: 'infra_apply',
    label: 'Changing infrastructure (terraform apply / destroy)',
    description: 'terraform / tofu / terragrunt apply and destroy, pulumi up / destroy, cdk deploy / destroy.',
    examples: ['terraform apply -auto-approve', 'terraform -chdir=infra destroy', 'pulumi up --yes'],
    matchCommand: (cmd) => {
      const spec = INFRA[prog(cmd)];
      if (!spec) return false;
      const s = subcommand(cmd.argv, 1, spec.skip);
      if (!s) return false;
      if (s.sub === 'run-all' || s.sub === 'run') return cmd.argv.slice(s.at + 1).some((a) => a === 'apply' || a === 'destroy');
      return spec.subs.includes(s.sub);
    },
  },
  {
    id: 'package_publish',
    label: 'Publishing a package (npm publish)',
    description: 'Sends a package to a public registry (npm, pnpm, yarn, cargo, gem, PyPI…). Publishing cannot be fully undone.',
    examples: ['npm publish', 'pnpm publish --access public', 'cargo publish', 'twine upload dist/*'],
    matchCommand: (cmd) => {
      const shapes = PUBLISHERS[prog(cmd)];
      if (!shapes) return false;
      const args = cmd.argv.slice(1);
      if (args.includes('--dry-run') || args.includes('-n') || args.includes('--dryrun')) return false;
      const words = positional(args).map((w) => w.toLowerCase());
      return shapes.some((shape) => shape.every((w, i) => words[i] === w));
    },
  },
  {
    id: 'chmod_recursive',
    label: 'Permissions for everyone (chmod -R 777)',
    description: 'Recursively gives everyone write access, or changes the owner / permissions of /, ~ or directories outside the working directory.',
    examples: ['chmod -R 777 .', 'chmod -R a+w /var/www', 'sudo chown -R me /'],
    matchCommand: (cmd, env) => {
      const p = prog(cmd);
      if (p !== 'chmod' && p !== 'chown' && p !== 'chgrp') return false;
      const args = cmd.argv.slice(1);
      const recursive = hasFlag(args, 'R', ['--recursive']);
      const [mode, ...targets] = positional(args);
      if (!mode) return false;
      if (p === 'chmod' && worldWritable(mode) && (recursive || targets.some((t) => ROOTISH.test(t)))) return true;
      return recursive && targets.some((t) => ROOTISH.test(t) || (t.startsWith('/') && !insideCwd(t, env.cwd)) || t.startsWith('~'));
    },
  },
  {
    id: 'remote_code',
    label: 'Running code from the internet (curl … | sh)',
    description: 'Downloaded or decoded text goes straight into a shell or interpreter (curl | sh, bash <(curl …), eval "$(wget …)", base64 -d | sh).',
    examples: ['curl -fsSL https://example.com/install.sh | sh', 'bash -c "$(curl -fsSL …)"', 'sudo bash <(wget -qO- …)'],
    matchCommand: (cmd) => {
      if (!CODE_RUNNERS.has(prog(cmd))) return false;
      return cmd.pipeFrom.some(fetchesOrDecodes) || cmd.subs.some(fetchesOrDecodes);
    },
  },
  {
    id: 'disk_wipe',
    label: 'Overwriting a disk (mkfs, dd to a device)',
    description: 'Formats or overwrites a whole block device.',
    examples: ['mkfs.ext4 /dev/sdb1', 'dd if=/dev/zero of=/dev/disk2', 'diskutil eraseDisk …'],
    matchCommand: (cmd) => {
      const p = prog(cmd);
      if (p.startsWith('mkfs') || p === 'wipefs' || p === 'mke2fs' || p === 'newfs') return true;
      if (p === 'dd') return cmd.argv.some((a) => /^of=\/dev\//.test(a));
      if (p === 'shred') return cmd.argv.some((a) => a.startsWith('/dev/'));
      if (p === 'diskutil') return cmd.argv.some((a) => /^(erase\w*|zeroDisk|randomDisk|secureErase|partitionDisk|reformat)$/i.test(a));
      return false;
    },
  },
  {
    id: 'unreadable_command',
    label: 'Command too complex to check',
    description: 'The command is so long or so deeply nested that Hive5 cannot check what it will do.',
    examples: [],
    matchAnalysis: (a) => a.opaque,
  },
];

/** program names tried when a command's program cannot be known (`$X -rf /`, `$(echo git) push -f`) */
const DYNAMIC_CANDIDATES = ['rm', 'git', 'chmod', 'kubectl', 'terraform', 'npm', 'psql', 'sh', 'prisma'];

function ruleMatches(rule: StopRule, cmd: ShellCommand, env: PermissionEnv): boolean {
  if (!rule.matchCommand) return false;
  if (rule.matchCommand(cmd, env)) return true;
  if (!cmd.dynamic) return false;
  return DYNAMIC_CANDIDATES.some((p) => rule.matchCommand!({ ...cmd, argv: [p, ...cmd.argv.slice(1)], dynamic: false }, env));
}

// ---- custom rules -----------------------------------------------------------------------------

export const MAX_STOP_PATTERN = 300;
export const MAX_STOP_LABEL = 120;
const PROGRAM_WORD = /^[A-Za-z0-9._+-]+$/;

/**
 * Validate an admin's stop pattern: a program name, then words that must appear in this order
 * among its arguments (other words may come between), `*` matching any text inside a word and
 * `NAME=value` matching a variable of the command (`NODE_ENV=prod*`). Examples:
 * `docker system prune`, `gh repo delete`, `aws s3 rm --recursive`, `npm run deploy:*`.
 */
export function parseStopPattern(pattern: string): { ok: true; words: string[] } | { ok: false; reason: string } {
  const text = pattern.trim();
  if (!text) return { ok: false, reason: 'Enter a command, e.g. "docker system prune".' };
  if (text.length > MAX_STOP_PATTERN) return { ok: false, reason: `The pattern may have at most ${MAX_STOP_PATTERN} characters.` };
  const words = patternWords(text);
  if (!words) return { ok: false, reason: 'The pattern is the words of a command, without ;, &&, |, redirections and $(…). Any matching command in a chain stops all of it.' };
  if (!words.length || words.length > 16) return { ok: false, reason: 'The pattern must have 1 to 16 words.' };
  if (!PROGRAM_WORD.test(words[0]!)) return { ok: false, reason: 'The first word is the program name (e.g. docker, gh, aws), without * and a path.' };
  if (words.some((w) => !w || w === '**')) return { ok: false, reason: 'An empty word or "**" is not allowed.' };
  return { ok: true, words };
}

const compiled = new Map<string, ((cmd: ShellCommand) => boolean) | null>();

function globRe(word: string): RegExp {
  return new RegExp(`^${word.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 's');
}

function compileCustom(pattern: string): ((cmd: ShellCommand) => boolean) | null {
  if (compiled.has(pattern)) return compiled.get(pattern)!;
  const parsed = parseStopPattern(pattern);
  let fn: ((cmd: ShellCommand) => boolean) | null = null;
  if (parsed.ok) {
    const [program, ...rest] = parsed.words;
    const envWords: [string, RegExp][] = [];
    const argWords: RegExp[] = [];
    for (const w of rest) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(w);
      if (m) envWords.push([m[1]!, globRe(m[2]!)]);
      else argWords.push(globRe(w));
    }
    const name = program!.toLowerCase();
    fn = (cmd) => {
      if (shellProgramName(cmd.argv[0] ?? '') !== name) return false;
      for (const [k, re] of envWords) {
        const v =
          cmd.env[k] ??
          cmd.argv
            .slice(1)
            .find((a) => a.startsWith(`${k}=`))
            ?.slice(k.length + 1);
        if (v === undefined || !re.test(v)) return false;
      }
      let j = 1;
      for (const re of argWords) {
        while (j < cmd.argv.length && !re.test(cmd.argv[j]!)) j += 1;
        if (j >= cmd.argv.length) return false;
        j += 1;
      }
      return true;
    };
  }
  if (compiled.size > 500) compiled.clear();
  compiled.set(pattern, fn);
  return fn;
}

// ---- matching ---------------------------------------------------------------------------------

/** Tools that run a shell command, by name; `command` is a string or an argv array (Codex). */
const SHELL_TOOLS = /^(bash|shell|exec_command|local_shell|run_shell_command|terminal|run_terminal_cmd)$/i;

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function quote(a: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}

/** the shell command of a call, or null when the tool does not run one */
export function shellCommandOf(call: PermissionToolCall): string | null {
  if (!call.tool || !SHELL_TOOLS.test(call.tool)) return null;
  const input = call.input && typeof call.input === 'object' && !Array.isArray(call.input) ? (call.input as Record<string, unknown>) : {};
  const command = input['command'] ?? input['cmd'];
  if (Array.isArray(command))
    return command
      .filter((a): a is string => typeof a === 'string')
      .map(quote)
      .join(' ');
  return str(command);
}

function ref(rule: StopRule): StopRuleRef {
  return { id: rule.id, label: rule.label, description: rule.description, builtin: true };
}

/** The first stop rule (built-in first, then custom) the call matches, or null. */
export function matchStopRule(call: PermissionToolCall, env: PermissionEnv, custom: readonly CustomStopRuleSpec[] = []): StopRuleRef | null {
  if (call.kind !== 'tool' || !call.tool) return null;
  const command = shellCommandOf(call);
  if (command === null) {
    for (const rule of STOP_RULES) if (rule.matchTool?.(call)) return ref(rule);
    return null;
  }
  const analysis = analyzeShellCommand(command);
  for (const rule of STOP_RULES) {
    if (rule.matchAnalysis?.(analysis)) return ref(rule);
    if (analysis.commands.some((c) => ruleMatches(rule, c, env))) return ref(rule);
  }
  for (const c of custom) {
    const fn = compileCustom(c.pattern);
    if (fn && analysis.commands.some(fn)) return { id: c.id, label: c.label, description: c.description ?? `The command matches the pattern "${c.pattern}".`, builtin: false };
  }
  return null;
}

/** The built-in rules as the lists show them. */
export function builtinStopRuleInfos(): StopRuleInfo[] {
  return STOP_RULES.map((r) => ({ id: r.id, label: r.label, description: r.description, builtin: true, examples: [...r.examples] }));
}
