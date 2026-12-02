import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EGRESS_ORG_POLICY,
  EGRESS_DEFAULT_ALLOWLIST,
  effectiveEgress,
  egressNetworkPolicy,
  urlOrigin,
  withoutMcpOrigins,
  egressOrgPolicySchema,
  egressProjectPolicySchema,
  parseEgressEntry,
  type EgressOrgPolicy,
} from './egress.ts';

const ok = (raw: string) => {
  const r = parseEgressEntry(raw);
  if (!r.ok) throw new Error(`${raw}: ${r.error}`);
  return r.entry;
};

describe('egress allowlist entries (PLQ-555)', () => {
  it('normalizes domain names and subdomain wildcards', () => {
    expect(ok('Example.COM')).toBe('example.com');
    expect(ok(' registry.corp.example. ')).toBe('registry.corp.example');
    expect(ok('*.Corp.example')).toBe('*.corp.example');
    expect(ok('xn--bcher-kva.example')).toBe('xn--bcher-kva.example');
    expect(ok('a-b.c0.io')).toBe('a-b.c0.io');
  });

  it.each([
    ['', 'empty'],
    ['*', 'a bare wildcard'],
    ['*.com', 'a wildcard over one label'],
    ['localhost', 'a single label'],
    ['intranet', 'a single label'],
    ['10.0.0.1', 'an IPv4 address'],
    ['169.254.169.254', 'the metadata address'],
    ['[::1]', 'an IPv6 literal'],
    ['::1', 'an IPv6 literal without brackets'],
    ['https://example.com', 'a scheme'],
    ['example.com:443', 'a port'],
    ['example.com/path', 'a path'],
    ['user@example.com', 'credentials'],
    ['foo.*.example.com', 'a wildcard in the middle'],
    ['*.*.example.com', 'two wildcards'],
    ['-bad.example', 'a leading hyphen'],
    ['bad-.example', 'a trailing hyphen'],
    ['under_score.example', 'an underscore'],
    ['ex ample.com', 'a space'],
    ['bücher.example', 'non-ASCII (punycode is required)'],
    ['a..example', 'an empty label'],
    [`${'a'.repeat(64)}.example`, 'a label over 63 characters'],
    [`${'a.'.repeat(127)}example`, 'a name over 253 characters'],
  ])('refuses %j (%s)', (raw) => {
    expect(parseEgressEntry(raw).ok).toBe(false);
  });

  it('the schemas normalize, dedupe and bound the lists', () => {
    expect(egressOrgPolicySchema.parse({ enforced: true, includeDefaults: true, allow: ['A.example', 'a.example', '*.b.example'] }).allow).toEqual(['a.example', '*.b.example']);
    expect(egressOrgPolicySchema.safeParse({ enforced: true, includeDefaults: true, allow: ['10.0.0.1'] }).success).toBe(false);
    expect(egressOrgPolicySchema.safeParse({ enforced: true, includeDefaults: true, allow: Array.from({ length: 201 }, (_, i) => `h${i}.example`) }).success).toBe(false);
    expect(egressOrgPolicySchema.safeParse({ enforced: 'yes', includeDefaults: true, allow: [] }).success).toBe(false);
    expect(egressProjectPolicySchema.safeParse({ enforce: false, add: ['x.example'], remove: ['X.example'] }).success).toBe(false);
    expect(egressProjectPolicySchema.parse({ enforce: false, add: ['x.example'], remove: ['github.com'] })).toEqual({ enforce: false, add: ['x.example'], remove: ['github.com'] });
  });
});

describe('effectiveEgress: how the org list and a project override combine', () => {
  const org: EgressOrgPolicy = { enforced: true, includeDefaults: true, allow: ['registry.corp.example'], agentExtraDomains: false, agentFullAccess: false };

  it('the org list alone: defaults + own entries, only the own ones in `allow`', () => {
    const eff = effectiveEgress(org, null);
    expect(eff).toMatchObject({ restricted: true, restrictedBy: 'org', includeDefaults: true, allow: ['registry.corp.example'], unmatchedRemovals: [] });
    expect(eff.entries).toEqual([...EGRESS_DEFAULT_ALLOWLIST, 'registry.corp.example']);
  });

  it('an org without saved settings is restricted to the default list by default (PLQ-560, D53)', () => {
    expect(DEFAULT_EGRESS_ORG_POLICY).toEqual({ enforced: true, includeDefaults: true, allow: [], agentExtraDomains: false, agentFullAccess: false });
    expect(effectiveEgress(null, null)).toMatchObject({ restricted: true, restrictedBy: 'default', includeDefaults: true, allow: [] });
    expect(egressNetworkPolicy(effectiveEgress(null, null))).toEqual({ mode: 'proxy', includeDefaults: true, allow: [] });
    // the same policy saved by an admin is explicit
    expect(effectiveEgress(DEFAULT_EGRESS_ORG_POLICY, null).restrictedBy).toBe('org');
    // a project's own switch is explicit even when the org only has the default
    expect(effectiveEgress(null, { enforce: true, add: [], remove: [] }).restrictedBy).toBe('project');
    // switched off by an admin: nothing is restricted
    expect(effectiveEgress({ ...DEFAULT_EGRESS_ORG_POLICY, enforced: false }, null)).toMatchObject({ restricted: false, restrictedBy: null });
    expect(egressNetworkPolicy(effectiveEgress({ ...DEFAULT_EGRESS_ORG_POLICY, enforced: false }, null), ['http://127.0.0.1:8787/mcp/run'])).toBeNull();
  });

  it('a project extends (add) and narrows (remove) the org list', () => {
    const eff = effectiveEgress(org, { enforce: false, add: ['api.partner.example'], remove: ['registry.corp.example'] });
    expect(eff.entries).not.toContain('registry.corp.example');
    expect(eff.entries).toContain('api.partner.example');
    expect(eff.includeDefaults).toBe(true);
    expect(eff.allow).toEqual(['api.partner.example']);
  });

  it('removing a default entry sends the full list without the daemon defaults', () => {
    const eff = effectiveEgress(org, { enforce: false, add: [], remove: ['*.github.com', 'nothing.example'] });
    expect(eff.includeDefaults).toBe(false);
    expect(eff.allow).toEqual(eff.entries);
    expect(eff.entries).not.toContain('*.github.com');
    expect(eff.entries).toContain('github.com');
    expect(eff.unmatchedRemovals).toEqual(['nothing.example']);
  });

  it('removing an entry never subtracts a subdomain from a wildcard', () => {
    const eff = effectiveEgress(org, { enforce: false, add: [], remove: ['api.github.com'] });
    expect(eff.entries).toContain('*.github.com');
    expect(eff.unmatchedRemovals).toEqual(['api.github.com']);
  });

  it('a project can switch the restriction on, never off', () => {
    const off: EgressOrgPolicy = { ...org, enforced: false };
    expect(effectiveEgress(off, { enforce: true, add: [], remove: [] })).toMatchObject({ restricted: true, restrictedBy: 'project' });
    expect(effectiveEgress(org, { enforce: false, add: [], remove: [] })).toMatchObject({ restricted: true, restrictedBy: 'org' });
  });

  it('without the defaults only the own entries apply', () => {
    const eff = effectiveEgress({ enforced: true, includeDefaults: false, allow: ['a.example'] }, { enforce: false, add: ['b.example'], remove: [] });
    expect(eff).toMatchObject({ includeDefaults: false, entries: ['a.example', 'b.example'], allow: ['a.example', 'b.example'] });
  });

  it('the network policy pins the origins of the MCP URLs (PLQ-560)', () => {
    const eff = effectiveEgress(org, null);
    expect(egressNetworkPolicy(eff, ['http://127.0.0.1:8787/mcp/run', 'http://127.0.0.1:8787/mcp/run', 'not a url', 'ftp://x.example/'])).toEqual({
      mode: 'proxy',
      includeDefaults: true,
      allow: ['registry.corp.example'],
      mcpOrigins: ['http://127.0.0.1:8787'],
    });
    expect(egressNetworkPolicy(eff, ['https://Hive.Example-c.ts.net:443/mcp/run'])?.mcpOrigins).toEqual(['https://hive.example-c.ts.net']);
    expect(urlOrigin('https://hive.example.com:8443/mcp/run?x=1')).toBe('https://hive.example.com:8443');
    expect(urlOrigin('file:///etc/passwd')).toBeNull();
  });

  it('without egress_mcp the exact MCP host joins the allowlist once, never an IP (PLQ-555 behaviour)', () => {
    const eff = effectiveEgress(org, null);
    const pinned = egressNetworkPolicy(eff, ['https://hive.example.com/mcp/run'])!;
    expect(withoutMcpOrigins(pinned)).toEqual({ mode: 'proxy', includeDefaults: true, allow: ['registry.corp.example', 'hive.example.com'] });
    expect(withoutMcpOrigins(egressNetworkPolicy(eff, ['http://127.0.0.1:8787/mcp/run', 'https://registry.corp.example/x'])!)).toEqual({
      mode: 'proxy',
      includeDefaults: true,
      allow: ['registry.corp.example'],
    });
  });
});
