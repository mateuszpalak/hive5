import { describe, expect, it } from 'vitest';
import { agentNetworkRefusal, agentNetworkSettingSchema, agentRunNetwork, effectiveAgentEgress, providerEgressDomains } from './agent-network.ts';
import { EGRESS_DEFAULT_ALLOWLIST, egressNetworkPolicy, egressOrgPolicySchema, type EgressOrgPolicy } from './egress.ts';

const CLAUDE = ['anthropic.com', '*.anthropic.com', 'claude.ai', '*.claude.ai', 'claude.com', '*.claude.com'];
const org = (over: Partial<EgressOrgPolicy> = {}): EgressOrgPolicy => ({
  enforced: true,
  includeDefaults: true,
  allow: ['registry.corp.example'],
  agentExtraDomains: false,
  agentFullAccess: false,
  ...over,
});
const agent = (mode: 'none' | 'allowlist' | 'allowlist_plus' | 'full', extraDomains: string[] = [], provider = 'claude') => ({ provider, network: { mode, extraDomains } });

describe('agent network setting (PLQ-562)', () => {
  it('validates strictly and keeps extra domains only for allowlist_plus', () => {
    expect(agentNetworkSettingSchema.parse({ mode: 'allowlist_plus', extraDomains: ['API.x.example', 'api.x.example'] })).toEqual({ mode: 'allowlist_plus', extraDomains: ['api.x.example'] });
    expect(agentNetworkSettingSchema.parse({ mode: 'none', extraDomains: ['a.example'] })).toEqual({ mode: 'none', extraDomains: [] });
    expect(agentNetworkSettingSchema.parse({ mode: 'full' })).toEqual({ mode: 'full', extraDomains: [] });
    expect(agentNetworkSettingSchema.safeParse({ mode: 'allowlist_plus', extraDomains: ['10.0.0.1'] }).success).toBe(false);
    expect(agentNetworkSettingSchema.safeParse({ mode: 'allowlist_plus', extraDomains: ['*.com'] }).success).toBe(false);
    expect(agentNetworkSettingSchema.safeParse({ mode: 'open' }).success).toBe(false);
  });

  it('the org permissions are off by default and absent in a request means off', () => {
    expect(egressOrgPolicySchema.parse({ enforced: true, includeDefaults: true, allow: [] })).toMatchObject({ agentExtraDomains: false, agentFullAccess: false });
  });

  it('refuses only a widening the org does not permit', () => {
    const none = {};
    expect(agentNetworkRefusal({ mode: 'none', extraDomains: [] }, none)).toBeNull();
    expect(agentNetworkRefusal({ mode: 'allowlist', extraDomains: [] }, none)).toBeNull();
    expect(agentNetworkRefusal({ mode: 'allowlist_plus', extraDomains: [] }, none)).toBeNull();
    expect(agentNetworkRefusal({ mode: 'allowlist_plus', extraDomains: ['a.example'] }, none)).toBe('extra_domains_not_permitted');
    expect(agentNetworkRefusal({ mode: 'allowlist_plus', extraDomains: ['a.example'] }, { agentExtraDomains: true })).toBeNull();
    expect(agentNetworkRefusal({ mode: 'full', extraDomains: [] }, { agentExtraDomains: true })).toBe('full_access_not_permitted');
    expect(agentNetworkRefusal({ mode: 'full', extraDomains: [] }, { agentFullAccess: true })).toBeNull();
  });

  it('allowlist (and no setting) is the org / project result unchanged', () => {
    const eff = effectiveAgentEgress(org(), { enforce: false, add: ['p.example'], remove: [] }, agent('allowlist'));
    expect(eff).toMatchObject({ restricted: true, restrictedBy: 'org', access: 'allowlist', downgraded: null, allow: ['registry.corp.example', 'p.example'] });
    expect(effectiveAgentEgress(org(), null, { provider: 'claude' }).access).toBe('allowlist');
    // PLQ-560: an org that never saved keeps `default`
    expect(effectiveAgentEgress(null, null, agent('allowlist')).restrictedBy).toBe('default');
  });

  it('none: the provider domains the list keeps, always an explicit restriction', () => {
    const eff = effectiveAgentEgress(org({ enforced: false }), null, agent('none'));
    expect(eff).toMatchObject({ restricted: true, restrictedBy: 'agent', includeDefaults: false, entries: CLAUDE, allow: CLAUDE, access: 'none' });
    expect(effectiveAgentEgress(null, null, agent('none')).restrictedBy).toBe('agent');
    // never adds what the org / project removed
    const narrowed = effectiveAgentEgress(org(), { enforce: false, add: [], remove: ['claude.ai', '*.claude.ai'] }, agent('none'));
    expect(narrowed.entries).toEqual(['anthropic.com', '*.anthropic.com', 'claude.com', '*.claude.com']);
    expect(effectiveAgentEgress(org(), null, agent('none', [], 'codex')).entries).toEqual(providerEgressDomains('codex'));
    expect(effectiveAgentEgress(org(), null, agent('none', [], 'other')).entries).toEqual([]);
    // the policy a run sends: the list plus the pinned MCP origin, nothing else
    expect(egressNetworkPolicy(eff, ['http://127.0.0.1:3000/mcp/run'])).toEqual({ mode: 'proxy', allow: CLAUDE, includeDefaults: false, mcpOrigins: ['http://127.0.0.1:3000'] });
  });

  it('allowlist_plus adds the agent domains when permitted, only where the list applies', () => {
    const plus = agent('allowlist_plus', ['api.partner.example', 'registry.corp.example']);
    const eff = effectiveAgentEgress(org({ agentExtraDomains: true }), null, plus);
    expect(eff).toMatchObject({ access: 'allowlist_plus', extraDomains: ['api.partner.example'], allow: ['registry.corp.example', 'api.partner.example'] });
    expect(eff.entries).toHaveLength(EGRESS_DEFAULT_ALLOWLIST.length + 2);
    expect(effectiveAgentEgress(org({ enforced: false, agentExtraDomains: true }), null, plus).restricted).toBe(false);
    // not permitted (any more): the stricter result
    const down = effectiveAgentEgress(org(), null, plus);
    expect(down).toMatchObject({ requested: 'allowlist_plus', access: 'allowlist', downgraded: 'extra_domains_not_permitted', allow: ['registry.corp.example'], extraDomains: [] });
  });

  it('full lifts the restriction only when permitted', () => {
    expect(effectiveAgentEgress(org({ agentFullAccess: true }), { enforce: true, add: [], remove: [] }, agent('full'))).toMatchObject({ restricted: false, restrictedBy: null, access: 'full' });
    const down = effectiveAgentEgress(org(), null, agent('full'));
    expect(down).toMatchObject({ restricted: true, access: 'allowlist', downgraded: 'full_access_not_permitted' });
    expect(effectiveAgentEgress(null, null, agent('full')).restrictedBy).toBe('default');
  });

  it('records what a run got', () => {
    const eff = effectiveAgentEgress(org(), null, agent('full'));
    expect(agentRunNetwork(eff)).toEqual({ requested: 'full', access: 'allowlist', restricted: true, entries: EGRESS_DEFAULT_ALLOWLIST.length + 1, downgraded: 'full_access_not_permitted' });
    expect(agentRunNetwork(eff, false)).toMatchObject({ restricted: false, entries: 0 });
  });

  it('records the forced restriction of an unattended start (D60, b1)', () => {
    // "Full access" permitted: an attended run is open, an unattended one gets the allowlist
    const full = effectiveAgentEgress(org({ agentFullAccess: true }), null, agent('full'));
    expect(agentRunNetwork(full)).toMatchObject({ access: 'full', restricted: false });
    expect(agentRunNetwork(full, true, true)).toEqual({ requested: 'full', access: 'allowlist', restricted: true, entries: full.entries.length, downgraded: null, forced: true });
    // "No network" stays what it is, only marked as forced
    const none = effectiveAgentEgress(org(), null, agent('none'));
    expect(agentRunNetwork(none, true, true)).toMatchObject({ access: 'none', restricted: true, forced: true });
    // not applied (no proxy): nothing is forced
    expect(agentRunNetwork(full, false, true)).not.toHaveProperty('forced');
  });
});
