import { z } from 'zod';
import type { Id, IsoDate } from './domain.ts';

/**
 * PLQ-555 (D53): the egress allowlist of agent runs, edited by org admins in Settings → Agent
 * network, with an optional override per project.
 *
 * The daemon enforces it with its egress proxy (`isolation.network: {mode: 'proxy', allow,
 * includeDefaults}`, docs/HIVE5-CORE.md §9.7). This file holds the stored shapes, the strict
 * validation of entries and the one function that combines the org list with a project override
 * (`effectiveEgress`), shared by the server (what a run gets) and the UI (what the panel shows).
 *
 * How the org list and a project override combine ("narrow" and "extend"):
 *
 *   restricted = org.enforced OR project.enforce
 *   base       = (org.includeDefaults ? EGRESS_DEFAULT_ALLOWLIST : []) ∪ org.allow
 *   effective  = (base \ project.remove) ∪ project.add
 *
 * - `project.remove` narrows: it drops entries of the org list (default entries included) for that
 *   project. It removes whole entries, as written; it never subtracts a subdomain from a wildcard
 *   (`*.github.com` stays unless `*.github.com` itself is removed).
 * - `project.add` extends: entries only that project's runs may reach.
 * - An entry cannot be both added and removed by the same project (refused), so the order of the
 *   two steps never matters.
 * - `project.enforce` can switch the restriction on for one project while the org has it off; a
 *   project can never switch it off when the org has it on (that would widen what agents reach).
 *
 *   GET    /api/agents/egress                       the org policy, overrides, defaults (members read)
 *   PUT    /api/agents/egress                       the org policy (admins)
 *   PUT    /api/agents/egress/projects/:projectId   a project's override (admins)
 *   DELETE /api/agents/egress/projects/:projectId   remove the override (admins)
 */

/**
 * The daemon's built-in default allowlist (`DEFAULT_ALLOWLIST` in
 * `crates/hive5-core/src/egress/mod.rs`, docs/HIVE5-CORE.md §9.7), grouped for display. A test
 * keeps this copy equal to the Rust list.
 */
export const EGRESS_DEFAULT_GROUPS = [
  { id: 'claude', domains: ['anthropic.com', '*.anthropic.com', 'claude.ai', '*.claude.ai', 'claude.com', '*.claude.com'] },
  { id: 'codex', domains: ['openai.com', '*.openai.com', 'chatgpt.com', '*.chatgpt.com'] },
  {
    id: 'git',
    domains: ['github.com', '*.github.com', '*.githubusercontent.com', 'gitlab.com', '*.gitlab.com', 'bitbucket.org', '*.bitbucket.org', 'codeberg.org'],
  },
  {
    id: 'packages',
    domains: [
      'registry.npmjs.org',
      'registry.yarnpkg.com',
      'repo.yarnpkg.com',
      'pypi.org',
      'files.pythonhosted.org',
      'crates.io',
      '*.crates.io',
      'proxy.golang.org',
      'sum.golang.org',
      'rubygems.org',
      '*.rubygems.org',
      'repo.maven.apache.org',
      'repo1.maven.org',
      'plugins.gradle.org',
      'services.gradle.org',
      'api.nuget.org',
      'repo.packagist.org',
    ],
  },
] as const satisfies readonly { id: string; domains: readonly string[] }[];

export type EgressDefaultGroup = (typeof EGRESS_DEFAULT_GROUPS)[number]['id'];

export const EGRESS_DEFAULT_ALLOWLIST: readonly string[] = EGRESS_DEFAULT_GROUPS.flatMap((g) => g.domains);

/** the daemon refuses a session allowlist with more entries (`MAX_ALLOWLIST`) */
export const EGRESS_MAX_ENTRIES = 512;
/** most entries one stored list (org `allow`, project `add` / `remove`) may have */
export const EGRESS_MAX_LIST = 200;

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Normalize and check one allowlist entry, stricter than the daemon (which also accepts `_` and
 * single-label names): `example.com` (that name only) or `*.example.com` (its subdomains, not the
 * apex). Lowercase, one trailing dot dropped. Refused: IP addresses, ports, schemes, paths,
 * `*`, wildcards anywhere but the first label, `*.com` (a wildcard over a single label), single
 * labels (`localhost`, `intranet`), labels with `_` or outside `a-z 0-9 -`, a numeric top-level
 * label, names over 253 characters. Non-ASCII names must be written in punycode (`xn--…`).
 * Returns the normalized entry or an English error.
 */
export function parseEgressEntry(raw: string): { ok: true; entry: string } | { ok: false; error: string } {
  const value = raw.trim().toLowerCase().replace(/\.$/, '');
  if (!value) return { ok: false, error: 'Enter a domain name' };
  const wildcard = value.startsWith('*.');
  const host = wildcard ? value.slice(2) : value;
  if (host.includes('*')) return { ok: false, error: 'A wildcard is allowed only as the first label: *.example.com' };
  if (/[/:@?#\s[\]]/.test(host)) return { ok: false, error: 'Enter only a domain name, without a scheme, port or path' };
  if (host.length > 253) return { ok: false, error: 'The domain name is too long' };
  const labels = host.split('.');
  if (labels.length < 2) return { ok: false, error: wildcard ? 'A wildcard needs a domain with at least two labels: *.example.com' : 'Enter a full domain name such as example.com' };
  if (!labels.every((l) => LABEL_RE.test(l))) return { ok: false, error: 'A domain name has only letters a-z, digits and hyphens (punycode for other letters)' };
  if (/^[0-9]+$/.test(labels[labels.length - 1]!)) return { ok: false, error: 'IP addresses are not allowed: enter a domain name' };
  return { ok: true, entry: wildcard ? `*.${host}` : host };
}

export const egressEntrySchema = z
  .string()
  .max(260)
  .transform((s, ctx) => {
    const r = parseEgressEntry(s);
    if (!r.ok) {
      ctx.addIssue({ code: 'custom', message: `${r.error}: ${s.slice(0, 80)}` });
      return z.NEVER;
    }
    return r.entry;
  });

const entryListSchema = z
  .array(egressEntrySchema)
  .max(EGRESS_MAX_LIST, `At most ${EGRESS_MAX_LIST} entries`)
  .transform((list) => [...new Set(list)]);

/** The org's policy. No stored row = `DEFAULT_EGRESS_ORG_POLICY`. */
export const egressOrgPolicySchema = z.object({
  /** agent runs reach the network only through the allowlist proxy */
  enforced: z.boolean(),
  /** start from the built-in default list (`EGRESS_DEFAULT_GROUPS`) */
  includeDefaults: z.boolean(),
  /** the org's own entries */
  allow: entryListSchema,
  /**
   * PLQ-562: agents may get their own extra domains on top of the org / project list (agent
   * setting "Network access: allowlist + extra domains"). Off by default; absent in a request = off.
   */
  agentExtraDomains: z.boolean().default(false),
  /** PLQ-562: agents may get unrestricted network access (agent setting "Full access"). Off by default. */
  agentFullAccess: z.boolean().default(false),
});
export type EgressOrgPolicy = z.infer<typeof egressOrgPolicySchema>;

/**
 * Default deny (D53, switched on by PLQ-560): an org that never saved its settings restricts its
 * runs to the default allowlist. Hive5's own tools stay reachable through the run's pinned MCP
 * origin (`mcpOrigins`, HIVE5-CORE.md §9.7). Where the executor cannot enforce the default (the
 * built-in runtime, a daemon or device without `egress-mcp` / `egress_mcp`), the run keeps the
 * direct network and its transcript says so; an org or project that switched the restriction on
 * explicitly never runs unrestricted (`restrictedBy` below).
 */
export const DEFAULT_EGRESS_ORG_POLICY: EgressOrgPolicy = { enforced: true, includeDefaults: true, allow: [], agentExtraDomains: false, agentFullAccess: false };

/** A project's override of the org policy (see the combination rule at the top). */
export const egressProjectPolicySchema = z
  .object({
    /** restrict this project's runs even when the org does not (never the other way round) */
    enforce: z.boolean(),
    /** extend: entries only this project's runs may reach */
    add: entryListSchema,
    /** narrow: entries of the org list (defaults included) this project's runs may not reach */
    remove: entryListSchema,
  })
  .refine((p) => !p.add.some((e) => p.remove.includes(e)), { message: 'An entry cannot be both added and removed', path: ['add'] });
export type EgressProjectPolicy = z.infer<typeof egressProjectPolicySchema>;

export interface EgressProjectOverride {
  projectId: Id;
  projectName: string;
  policy: EgressProjectPolicy;
  updatedAt: IsoDate;
}

/** GET /api/agents/egress */
export interface EgressSettingsResponse {
  org: EgressOrgPolicy;
  /** null = never changed (the defaults apply) */
  updatedAt: IsoDate | null;
  projects: EgressProjectOverride[];
  /** the built-in default list, grouped */
  defaults: typeof EGRESS_DEFAULT_GROUPS;
  /** the viewer may change it (org admin) */
  canManage: boolean;
}

/** What a run gets: `isolation.network` for the daemon and where each part came from. */
export interface EffectiveEgress {
  /** the run goes through the allowlist proxy */
  restricted: boolean;
  /**
   * why it is restricted: the org setting an admin saved, the project's own switch, the default of
   * an org that never saved its settings (`default`, enforced only where the executor fully
   * supports it, PLQ-560), the agent's own "Network access: none" (PLQ-562, `effectiveAgentEgress`
   * in agent-network.ts, an explicit restriction), or not at all
   */
  restrictedBy: 'org' | 'project' | 'default' | 'agent' | null;
  /** every allowed entry, normalized and without duplicates (defaults included) */
  entries: string[];
  /** `isolation.network.includeDefaults`: false when the project removed a default entry */
  includeDefaults: boolean;
  /** `isolation.network.allow`: the entries beyond the default list (all of them when `includeDefaults` is false) */
  allow: string[];
  /** project `remove` entries that match nothing in the org list (shown as a hint) */
  unmatchedRemovals: string[];
}

/**
 * Combine the org policy with a project's override (null = none). Pure; see the rule at the top.
 * `org: null` = the org never saved its settings: `DEFAULT_EGRESS_ORG_POLICY`, `restrictedBy: 'default'`.
 */
export function effectiveEgress(stored: Pick<EgressOrgPolicy, 'enforced' | 'includeDefaults' | 'allow'> | null, project: EgressProjectPolicy | null): EffectiveEgress {
  const org = stored ?? DEFAULT_EGRESS_ORG_POLICY;
  const base = [...new Set([...(org.includeDefaults ? EGRESS_DEFAULT_ALLOWLIST : []), ...org.allow])];
  const removed = new Set(project?.remove ?? []);
  const entries = [...new Set([...base.filter((e) => !removed.has(e)), ...(project?.add ?? [])])];
  const defaultsKept = org.includeDefaults && EGRESS_DEFAULT_ALLOWLIST.every((d) => !removed.has(d));
  const defaults = new Set(EGRESS_DEFAULT_ALLOWLIST);
  return {
    restricted: org.enforced || Boolean(project?.enforce),
    restrictedBy: stored?.enforced ? 'org' : project?.enforce ? 'project' : org.enforced ? 'default' : null,
    entries,
    includeDefaults: defaultsKept,
    allow: defaultsKept ? entries.filter((e) => !defaults.has(e)) : entries,
    unmatchedRemovals: [...removed].filter((e) => !base.includes(e)),
  };
}

/** `isolation.network` / `RunnerJob.network` of a restricted run (null = direct, as before). */
export interface EgressNetworkPolicy {
  mode: 'proxy';
  allow: string[];
  includeDefaults: boolean;
  /**
   * PLQ-560 (daemon capability `egress-mcp`, runner feature `egress_mcp`): the origin of the run's
   * Hive5 MCP URL (`http(s)://host[:port]`). The session reaches exactly that `host:port` even on
   * a loopback, LAN or tailnet address, and nothing else private (HIVE5-CORE.md §9.7).
   */
  mcpOrigins?: string[];
}

/** `http(s)://host[:port]` of a URL (the MCP origin a run pins), null for anything else. */
export function urlOrigin(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * The network policy a run sends: the effective allowlist, plus the origins of the Hive5 MCP URLs
 * the run uses (`mcpOrigins`, for executors with `egress-mcp` / `egress_mcp`).
 */
export function egressNetworkPolicy(eff: EffectiveEgress, mcpUrls: readonly string[] = []): EgressNetworkPolicy | null {
  if (!eff.restricted) return null;
  const origins = [...new Set(mcpUrls.map(urlOrigin).filter((o): o is string => o !== null))];
  return { mode: 'proxy', allow: [...eff.allow], includeDefaults: eff.includeDefaults, ...(origins.length ? { mcpOrigins: origins } : {}) };
}

/**
 * The policy for an executor without `egress-mcp` / `egress_mcp` (PLQ-555 behaviour): no
 * `mcpOrigins` (an older daemon would ignore them); instead the exact host of each origin joins
 * the allowlist when it is a domain name, so a server with a public name stays reachable. Loopback
 * and IP origins cannot be expressed this way.
 */
export function withoutMcpOrigins(network: EgressNetworkPolicy): EgressNetworkPolicy {
  const { mcpOrigins, ...rest } = network;
  const extra = (mcpOrigins ?? []).flatMap((o) => {
    const host = urlOrigin(o) ? new URL(o).hostname : '';
    const r = parseEgressEntry(host);
    return r.ok && !r.entry.startsWith('*.') && !rest.allow.includes(r.entry) ? [r.entry] : [];
  });
  return { ...rest, allow: [...rest.allow, ...new Set(extra)] };
}
