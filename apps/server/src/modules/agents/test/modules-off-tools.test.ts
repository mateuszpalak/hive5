import { describe, expect, it } from 'vitest';
import type { ServiceRegistry } from '../../../sdk.ts';
import { buildHiveTools } from '../tools.ts';
import { createLogger } from '../../../core/logger.ts';

const SILENT_LOG = createLogger({ level: 'silent' });

describe('agent tools of modules turned off', () => {
  const build = (modulesOff?: string[]) =>
    buildHiveTools({
      services: { optional: () => undefined } as unknown as ServiceRegistry,
      log: SILENT_LOG,
      agent: { id: 'agent1', name: 'A', orgId: 'org', ownerId: null, authorId: null, knowledgeScope: { kind: 'org' } },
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
    expect(build(['team', 'automations'])).toEqual(all);
  });

  it('leaves out the knowledge tools while knowledge is off, keeps memory', () => {
    const knowledge = ['search_knowledge', 'read_knowledge', 'search_code', 'read_code', 'write_knowledge'];
    const all = build();
    const off = build(['knowledge']);
    expect(off).toEqual(all.filter((n) => !knowledge.includes(n)));
    expect(off).toEqual(expect.arrayContaining(['remember', 'recall']));
  });
});
