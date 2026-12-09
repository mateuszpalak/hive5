import { describe, expect, it } from 'vitest';
import type { ServiceRegistry } from '../../../sdk.ts';
import { buildHiveTools } from '../tools.ts';

// PLQ-641 (D86): a run in an org where workflows are turned off is not given the workflow tools.
describe('agent tools of modules turned off', () => {
  const build = (modulesOff?: string[]) =>
    buildHiveTools({
      services: { optional: () => undefined } as unknown as ServiceRegistry,
      agent: { id: 'agent1', name: 'A', orgId: 'org', knowledgeScope: { kind: 'org' } },
      orgId: 'org',
      actingUserId: 'u1',
      runId: 'r1',
      context: {},
      requestApproval: async () => ({ approved: false, status: 'rejected', comment: null, decidedBy: null }),
      ...(modulesOff ? { modulesOff } : {}),
    }).map((t) => t.name);

  it('leaves out workflow_gate_decide while workflows are off, keeps the rest', () => {
    const all = build();
    expect(all).toContain('workflow_gate_decide');
    expect(build([])).toEqual(all);
    const off = build(['workflows']);
    expect(off).not.toContain('workflow_gate_decide');
    expect(off).toEqual(all.filter((n) => n !== 'workflow_gate_decide'));
    // other modules turned off do not touch it
    expect(build(['team', 'automations'])).toEqual(all);
  });
});
