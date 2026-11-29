import { describe, expect, it } from 'vitest';
import {
  API_CONTRACT_REVISION,
  SERVER_CAPABILITIES,
  contractCompatibility,
  missingCapabilities,
  readServerContract,
  serverContractInfo,
  serverHas,
  serverHealthSchema,
} from './index.ts';

describe('server contract (PLQ-421)', () => {
  it('announces this build’s revision and every capability once', () => {
    const info = serverContractInfo();
    expect(info.contractRevision).toBe(API_CONTRACT_REVISION);
    expect(info.capabilities).toEqual([...SERVER_CAPABILITIES]);
    expect(new Set(SERVER_CAPABILITIES).size).toBe(SERVER_CAPABILITIES.length);
    for (const id of SERVER_CAPABILITIES) expect(id).toMatch(/^[a-z][a-z0-9-]{1,40}$/);
  });

  it('parses the health of an older server (no contract fields) as revision 0 with unknown capabilities', () => {
    const health = serverHealthSchema.parse({ ok: true, version: '1.4.0', connections: 3 });
    const c = readServerContract(health);
    expect(c).toEqual({ revision: 0, capabilities: null });
    expect(serverHas(c, 'dm-tabs')).toBeNull();
    expect(missingCapabilities(c)).toEqual([]);
  });

  it('keeps known capabilities and ignores ids from a newer server', () => {
    const health = serverHealthSchema.parse({ ok: true, version: '2.0.0', contractRevision: 1, capabilities: ['dm-tabs', 'from-the-future'] });
    const c = readServerContract(health);
    expect(c.revision).toBe(1);
    expect([...(c.capabilities ?? [])]).toEqual(['dm-tabs']);
    expect(serverHas(c, 'dm-tabs')).toBe(true);
    expect(serverHas(c, 'herdr')).toBe(false);
    expect(missingCapabilities(c)).not.toContain('dm-tabs');
    expect(missingCapabilities(c)).toContain('herdr');
  });

  it('treats a malformed revision as legacy instead of trusting it', () => {
    expect(readServerContract({ contractRevision: -1 }).revision).toBe(0);
    expect(readServerContract({ contractRevision: 1.5 }).revision).toBe(0);
  });

  it('tells which side needs an update', () => {
    expect(contractCompatibility(1, 1)).toEqual({ status: 'ok' });
    expect(contractCompatibility(0, 1)).toEqual({ status: 'server-outdated', server: 0, required: 1 });
    expect(contractCompatibility(3, 1)).toEqual({ status: 'client-outdated', server: 3, client: 1 });
  });
});
