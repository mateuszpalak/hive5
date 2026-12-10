import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';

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

export const EGRESS_MAX_ENTRIES = 512;
export const EGRESS_MAX_LIST = 200;

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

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

export const egressOrgPolicySchema = z.object({
  enforced: z.boolean(),
  includeDefaults: z.boolean(),
  allow: entryListSchema,
  agentExtraDomains: z.boolean().default(false),
  agentFullAccess: z.boolean().default(false),
});
export type EgressOrgPolicy = z.infer<typeof egressOrgPolicySchema>;

export const DEFAULT_EGRESS_ORG_POLICY: EgressOrgPolicy = { enforced: true, includeDefaults: true, allow: [], agentExtraDomains: false, agentFullAccess: false };

export const egressProjectPolicySchema = z
  .object({
    enforce: z.boolean(),
    add: entryListSchema,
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

export interface EgressSettingsResponse {
  org: EgressOrgPolicy;
  updatedAt: IsoDate | null;
  projects: EgressProjectOverride[];
  defaults: typeof EGRESS_DEFAULT_GROUPS;
  canManage: boolean;
}

export interface EffectiveEgress {
  restricted: boolean;
  restrictedBy: 'org' | 'project' | 'default' | 'agent' | null;
  entries: string[];
  includeDefaults: boolean;
  allow: string[];
  unmatchedRemovals: string[];
}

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

export interface EgressNetworkPolicy {
  mode: 'proxy';
  allow: string[];
  includeDefaults: boolean;
  mcpOrigins?: string[];
}

export function urlOrigin(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

export function egressNetworkPolicy(eff: EffectiveEgress, mcpUrls: readonly string[] = []): EgressNetworkPolicy | null {
  if (!eff.restricted) return null;
  const origins = [...new Set(mcpUrls.map(urlOrigin).filter((o): o is string => o !== null))];
  return { mode: 'proxy', allow: [...eff.allow], includeDefaults: eff.includeDefaults, ...(origins.length ? { mcpOrigins: origins } : {}) };
}

export function withoutMcpOrigins(network: EgressNetworkPolicy): EgressNetworkPolicy {
  const { mcpOrigins, ...rest } = network;
  const extra = (mcpOrigins ?? []).flatMap((o) => {
    const host = urlOrigin(o) ? new URL(o).hostname : '';
    const r = parseEgressEntry(host);
    return r.ok && !r.entry.startsWith('*.') && !rest.allow.includes(r.entry) ? [r.entry] : [];
  });
  return { ...rest, allow: [...rest.allow, ...new Set(extra)] };
}
